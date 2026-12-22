# Vecta Form — Firestore Security Specification

## 1. Data Invariants
1. **Owner-Only Isolation**: Every document under `/users/{userId}` and its subcollections (`routineItems`, `workoutLogs`) belongs strictly to `userId == request.auth.uid`. No user may read, list, create, update, or delete another user's records.
2. **Verified Identity**: All writes require `request.auth != null && request.auth.token.email_verified == true`.
3. **Zero PII Storage**: No email, phone number, or physical address is stored in Firestore.
4. **Master Gate**: Subcollection documents (`routineItems`, `workoutLogs`) can only be written when the parent `/users/{userId}` document exists.
5. **Immutable Ownership & Timestamps**: `ownerId`, `exerciseId`, and `createdAt` cannot be modified after creation. All `createdAt`/`updatedAt` fields must equal `request.time`.
6. **Strict Schema & Bounds**: Every document enforces exact `hasAll` / `hasOnly` keys, ID regex `^[a-zA-Z0-9_\\-]+$`, bounded string lengths (`displayName <= 64`, `reps <= 24`, `note <= 160`), and numeric ranges (`sets` 1–12, `setsCompleted` 1–20).
7. **Append-Only History**: `workoutLogs` support `create` and `delete` by the owner, with `update` forbidden.

## 2. "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated read**: `GET /users/alice/routineItems/pushup` with `auth = null`.
2. **Cross-user read**: `GET /users/alice/routineItems/pushup` with `auth.uid = "bob"`.
3. **Unverified email write**: `CREATE /users/alice` with `email_verified = false`.
4. **Owner spoofing**: `CREATE /users/alice/routineItems/pushup` with `{ ownerId: "bob", ... }` as `alice`.
5. **Ghost / shadow field**: `CREATE /users/alice` with `{ ..., isAdmin: true }`.
6. **ID poisoning**: `CREATE /users/alice/routineItems/bad$id%20name` or 200-char doc ID.
7. **Sets out of bounds**: `UPDATE /users/alice/routineItems/pushup` with `{ sets: 999 }`.
8. **Reps string overflow**: `CREATE /users/alice/routineItems/pushup` with 100-char `reps`.
9. **Client timestamp forgery**: `CREATE /users/alice/workoutLogs/log1` with `createdAt: "2020-01-01T00:00:00Z"`.
10. **Immutable field mutation**: `UPDATE /users/alice/routineItems/pushup` changing `exerciseId` or `ownerId` or `createdAt`.
11. **Orphaned subcollection write**: `CREATE /users/alice/routineItems/pushup` when `/users/alice` does not exist.
12. **Blanket list query**: `LIST /users/alice/workoutLogs` as `bob` without owner match.
