import { GoogleGenAI, Type } from '@google/genai';
import { CIVIC_CATEGORIES, type PriorityLevel } from '../../src/types/civic.ts';
import { cosineSimilarity, haversineMeters } from './dbscan.ts';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface AnalyzeComplaintInput {
  title: string;
  description: string;
  selectedCategory: string;
  area?: string;
  lat?: number;
  lng?: number;
  imageBase64?: string;
  imageMimeType?: string;
  existingComplaints?: Array<{
    id: string;
    trackingId: string;
    title: string;
    description: string;
    category: string;
    status: string;
    lat?: number;
    lng?: number;
    embeddingVector?: number[];
  }>;
}

export interface AnalyzeComplaintOutput {
  status: 'completed' | 'pending_config' | 'error';
  detectedCategory: string;
  recommendedPriority: PriorityLevel;
  confidence: number;
  severityScore: number;
  severityLabel: string;
  visionFindings?: string;
  explainabilityReasons: string[];
  embeddingSummary: string;
  embeddingVector: number[];
  duplicateCandidates: Array<{
    complaintId: string;
    trackingId: string;
    title: string;
    similarity: number;
    distanceMeters?: number;
    status: string;
  }>;
  analyzedAt: string;
  note: string;
}

function projectEmbeddingToCompactVector(values: number[], targetDims = 48): number[] {
  if (!values.length) return [];
  const bucketSize = Math.max(1, Math.floor(values.length / targetDims));
  const compact: number[] = [];
  for (let i = 0; i < targetDims; i++) {
    const start = i * bucketSize;
    const end = i === targetDims - 1 ? values.length : Math.min(values.length, start + bucketSize);
    if (start >= values.length) {
      compact.push(0);
      continue;
    }
    let sum = 0;
    for (let j = start; j < end; j++) {
      sum += values[j];
    }
    compact.push(Number((sum / (end - start)).toFixed(6)));
  }
  const norm = Math.sqrt(compact.reduce((acc, v) => acc + v * v, 0));
  if (norm === 0) return compact;
  return compact.map((v) => Number((v / norm).toFixed(6)));
}

export async function analyzeComplaintWithGemini(
  input: AnalyzeComplaintInput
): Promise<{ ok: true; data: AnalyzeComplaintOutput } | { ok: false; errorCode: string; error: string }> {
  const ai = getGeminiClient();
  if (!ai) {
    return {
      ok: false,
      errorCode: 'AI_KEY_MISSING',
      error: 'GEMINI_API_KEY is not configured on the server. AI classification and embeddings are pending configuration.',
    };
  }

  try {
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];

    if (input.imageBase64 && input.imageMimeType) {
      parts.push({
        inlineData: {
          mimeType: input.imageMimeType,
          data: input.imageBase64,
        },
      });
    }

    const promptText = [
      'You are the CivicSense municipal complaint triage engine.',
      'Analyze the citizen complaint text (and attached photo if provided).',
      `Available categories: ${CIVIC_CATEGORIES.join(', ')}.`,
      `Citizen selected category: ${input.selectedCategory}`,
      `Title: ${input.title}`,
      `Description: ${input.description}`,
      input.area ? `Area: ${input.area}` : '',
      'Return structured JSON with:',
      '- detectedCategory: best matching category from the list above.',
      '- recommendedPriority: one of low, medium, high, critical.',
      '- confidence: number between 0 and 1.',
      '- severityScore: integer 0 to 100 based on public safety risk, infrastructure impact, and urgency.',
      '- severityLabel: Low, Moderate, High, or Critical.',
      '- visionFindings: concise factual description of civic hazards visible in the photo (or "No image attached for visual inspection." if no image).',
      '- explainabilityReasons: 3 to 5 transparent SHAP/LIME-style feature attribution explanations citing exact phrases, safety hazards, or visual cues that drove the priority and severity score.',
    ]
      .filter(Boolean)
      .join('\n');

    parts.push({ text: promptText });

    const [classificationResponse, embeddingResponse] = await Promise.all([
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
        config: {
          systemInstruction:
            'Classify municipal civic complaints objectively. Never fabricate visual details if no image is provided.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedCategory: { type: Type.STRING },
              recommendedPriority: { type: Type.STRING },
              confidence: { type: Type.NUMBER },
              severityScore: { type: Type.INTEGER },
              severityLabel: { type: Type.STRING },
              visionFindings: { type: Type.STRING },
              explainabilityReasons: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              'detectedCategory',
              'recommendedPriority',
              'confidence',
              'severityScore',
              'severityLabel',
              'visionFindings',
              'explainabilityReasons',
            ],
          },
        },
      }),
      ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: `${input.selectedCategory}: ${input.title}. ${input.description} ${input.area ?? ''}`.trim(),
      }),
    ]);

    const rawText = (classificationResponse.text ?? '{}').trim();
    const parsed = JSON.parse(rawText) as {
      detectedCategory?: string;
      recommendedPriority?: string;
      confidence?: number;
      severityScore?: number;
      severityLabel?: string;
      visionFindings?: string;
      explainabilityReasons?: string[];
    };

    const validPriorities: PriorityLevel[] = ['low', 'medium', 'high', 'critical'];
    const recommendedPriority: PriorityLevel = validPriorities.includes(parsed.recommendedPriority as PriorityLevel)
      ? (parsed.recommendedPriority as PriorityLevel)
      : 'medium';

    const fullEmbedding = embeddingResponse.embeddings?.[0]?.values ?? [];
    const compactVector = projectEmbeddingToCompactVector(fullEmbedding, 48);

    // Compute real cosine similarity against existing complaints with stored embeddings
    const duplicateCandidates: AnalyzeComplaintOutput['duplicateCandidates'] = [];
    if (compactVector.length > 0 && Array.isArray(input.existingComplaints)) {
      for (const existing of input.existingComplaints) {
        if (!Array.isArray(existing.embeddingVector) || existing.embeddingVector.length !== compactVector.length) {
          continue;
        }
        const sim = cosineSimilarity(compactVector, existing.embeddingVector);
        let distanceMeters: number | undefined;
        if (
          typeof input.lat === 'number' &&
          typeof input.lng === 'number' &&
          typeof existing.lat === 'number' &&
          typeof existing.lng === 'number'
        ) {
          distanceMeters = Math.round(haversineMeters(input.lat, input.lng, existing.lat, existing.lng));
        }

        if (sim >= 0.72 || (distanceMeters !== undefined && distanceMeters <= 200 && sim >= 0.58)) {
          duplicateCandidates.push({
            complaintId: existing.id,
            trackingId: existing.trackingId,
            title: existing.title,
            similarity: Number(sim.toFixed(3)),
            distanceMeters,
            status: existing.status,
          });
        }
      }
      duplicateCandidates.sort((a, b) => b.similarity - a.similarity);
    }

    const severityScore = Math.max(0, Math.min(100, Math.round(Number(parsed.severityScore ?? 50))));
    const confidence = Math.max(0, Math.min(1, Number((parsed.confidence ?? 0.8).toFixed(2))));

    return {
      ok: true,
      data: {
        status: 'completed',
        detectedCategory: parsed.detectedCategory || input.selectedCategory,
        recommendedPriority,
        confidence,
        severityScore,
        severityLabel: parsed.severityLabel || 'Moderate',
        visionFindings:
          parsed.visionFindings ||
          (input.imageBase64 ? 'Visual inspection completed.' : 'No image attached for visual inspection.'),
        explainabilityReasons: (parsed.explainabilityReasons ?? []).slice(0, 5),
        embeddingSummary: `48-dim normalized projection from gemini-embedding-2 (${fullEmbedding.length} raw dims)`,
        embeddingVector: compactVector,
        duplicateCandidates: duplicateCandidates.slice(0, 5),
        analyzedAt: new Date().toISOString(),
        note: input.imageBase64
          ? 'NLP classification, Gemini multimodal hazard inspection, and semantic embeddings completed. Standalone custom YOLO weights are pending external model deployment.'
          : 'NLP classification and semantic embeddings completed via Gemini AI.',
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini AI analysis failed';
    return {
      ok: false,
      errorCode: 'AI_EXECUTION_ERROR',
      error: message,
    };
  }
}
