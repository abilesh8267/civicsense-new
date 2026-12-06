# CivicSense Firestore Security Specification

## 1. Data Invariants
1. A user profile at `/users/{userId}` can only be created by the authenticated owner with `role == 'citizen'`. Users cannot self-assign `role == 'admin'` or mutate `role`.
2. Private complaint documents at `/complaints/{complaintId}` contain citizen PII (`reporterEmail`, `reporterName`, full street address) and are strictly readable only by `reporterUid == request.auth.uid` or `isAdmin()`.
3. Public tracking records at `/public_complaints/{trackingId}` never contain citizen email or full street PII; `list` queries are restricted to `isPublic == true`, `reporterUid == request.auth.uid`, or `isAdmin()`, while single-document `get` enables tracking by exact `trackingId`.
4. All creates enforce `createdAt == request.time`, `updatedAt == request.time`, and strict `hasAll`/`hasOnly` field allowlists plus string size caps.
5. Non-admin citizens cannot change complaint `status`, `priority`, `adminRemarks`, `reporterUid`, `trackingId`, or `createdAt`.
6. Once a complaint reaches a terminal status (`resolved` or `rejected`), only `isAdmin()` can modify it.

## 2. Dirty Dozen Adversarial Payloads
1. **Self-Assigned Admin Role**: Creating `/users/{uid}` with `{ role: "admin" }` -> `PERMISSION_DENIED`.
2. **Role Escalation Update**: Updating `/users/{uid}` changing `role` from `"citizen"` to `"admin"` -> `PERMISSION_DENIED`.
3. **Cross-User Profile Read**: Reading `/users/{otherUid}` as a non-admin citizen -> `PERMISSION_DENIED`.
4. **Identity Spoofing on Complaint Create**: Creating `/complaints/{id}` with `reporterUid` set to another user's UID -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: Creating `/complaints/{id}` with extra field `{ isVerified: true }` -> `PERMISSION_DENIED`.
6. **Status Skipping on Create**: Creating `/complaints/{id}` with `status: "resolved"` instead of `"submitted"` -> `PERMISSION_DENIED`.
7. **Timestamp Spoofing**: Creating `/complaints/{id}` with client-supplied past/future `createdAt` instead of `request.time` -> `PERMISSION_DENIED`.
8. **Resource Poisoning / Oversized ID**: Creating `/complaints/{200-char-invalid-id}` -> `PERMISSION_DENIED`.
9. **Unauthorized Status Mutation**: Citizen updating own complaint's `status` to `"resolved"` or adding `adminRemarks` -> `PERMISSION_DENIED`.
10. **Blanket List Scraping on Private Complaints**: Citizen running `list` on `/complaints` without `where('reporterUid', '==', uid)` -> `PERMISSION_DENIED`.
11. **PII Leak via Unauthenticated List**: Unauthenticated client listing `/public_complaints` without `where('isPublic', '==', true)` -> `PERMISSION_DENIED`.
12. **Terminal State Tampering**: Non-admin attempting to update a complaint whose `status` is `"resolved"` -> `PERMISSION_DENIED`.
