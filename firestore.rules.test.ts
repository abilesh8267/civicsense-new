// Security specification test vectors verifying the Dirty Dozen invariants in firestore.rules
export const DIRTY_DOZEN_CASES = [
  { name: 'Self-Assigned Admin Role on User Create', path: '/users/user1', op: 'create', expect: 'PERMISSION_DENIED' },
  { name: 'Role Escalation on User Update', path: '/users/user1', op: 'update', expect: 'PERMISSION_DENIED' },
  { name: 'Cross-User Profile Read', path: '/users/user2', op: 'get', expect: 'PERMISSION_DENIED' },
  { name: 'Identity Spoofing on Complaint Create', path: '/complaints/cmp_1', op: 'create', expect: 'PERMISSION_DENIED' },
  { name: 'Shadow Field Injection (isVerified)', path: '/complaints/cmp_2', op: 'create', expect: 'PERMISSION_DENIED' },
  { name: 'Status Skipping on Create', path: '/complaints/cmp_3', op: 'create', expect: 'PERMISSION_DENIED' },
  { name: 'Timestamp Spoofing', path: '/complaints/cmp_4', op: 'create', expect: 'PERMISSION_DENIED' },
  { name: 'Oversized / Invalid Document ID', path: '/complaints/' + 'a'.repeat(160), op: 'create', expect: 'PERMISSION_DENIED' },
  { name: 'Unauthorized Citizen Status Mutation', path: '/complaints/cmp_1', op: 'update', expect: 'PERMISSION_DENIED' },
  { name: 'Blanket List Scraping on Complaints', path: '/complaints', op: 'list', expect: 'PERMISSION_DENIED' },
  { name: 'Unauthenticated List on Private PublicComplaints', path: '/public_complaints', op: 'list', expect: 'PERMISSION_DENIED' },
  { name: 'Terminal State Tampering by Citizen', path: '/complaints/cmp_resolved', op: 'update', expect: 'PERMISSION_DENIED' },
];
