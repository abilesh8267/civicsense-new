export interface GeoPointInput {
  id: string;
  lat: number;
  lng: number;
  category: string;
  severityScore?: number;
}

export interface ComputedCluster {
  clusterId: string;
  centroidLat: number;
  centroidLng: number;
  complaintIds: string[];
  categories: string[];
  avgSeverity: number;
  radiusMeters: number;
}

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || !b.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function runDbscanClustering(
  points: GeoPointInput[],
  epsilonMeters = 450,
  minPts = 2
): { clusters: ComputedCluster[]; noiseIds: string[] } {
  const validPoints = points.filter(
    (p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180
  );

  const visited = new Set<string>();
  const clustered = new Set<string>();
  const noiseIds: string[] = [];
  const clusters: ComputedCluster[] = [];

  const regionQuery = (origin: GeoPointInput): GeoPointInput[] =>
    validPoints.filter((candidate) => haversineMeters(origin.lat, origin.lng, candidate.lat, candidate.lng) <= epsilonMeters);

  let clusterIndex = 1;

  for (const point of validPoints) {
    if (visited.has(point.id)) continue;
    visited.add(point.id);

    const neighbors = regionQuery(point);
    if (neighbors.length < minPts) {
      noiseIds.push(point.id);
      continue;
    }

    const clusterMembers: GeoPointInput[] = [point];
    clustered.add(point.id);

    const queue = [...neighbors];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (!visited.has(current.id)) {
        visited.add(current.id);
        const currentNeighbors = regionQuery(current);
        if (currentNeighbors.length >= minPts) {
          for (const n of currentNeighbors) {
            if (!queue.some((q) => q.id === n.id)) {
              queue.push(n);
            }
          }
        }
      }
      if (!clustered.has(current.id)) {
        clustered.add(current.id);
        clusterMembers.push(current);
      }
    }

    const centroidLat = clusterMembers.reduce((sum, m) => sum + m.lat, 0) / clusterMembers.length;
    const centroidLng = clusterMembers.reduce((sum, m) => sum + m.lng, 0) / clusterMembers.length;
    const maxDist = Math.max(
      ...clusterMembers.map((m) => haversineMeters(centroidLat, centroidLng, m.lat, m.lng)),
      50
    );
    const categories = Array.from(new Set(clusterMembers.map((m) => m.category)));
    const avgSeverity =
      clusterMembers.reduce((sum, m) => sum + (typeof m.severityScore === 'number' ? m.severityScore : 50), 0) /
      clusterMembers.length;

    clusters.push({
      clusterId: `CL-${String(clusterIndex++).padStart(3, '0')}`,
      centroidLat: Number(centroidLat.toFixed(6)),
      centroidLng: Number(centroidLng.toFixed(6)),
      complaintIds: clusterMembers.map((m) => m.id),
      categories,
      avgSeverity: Math.round(avgSeverity),
      radiusMeters: Math.round(maxDist),
    });
  }

  return { clusters, noiseIds };
}
