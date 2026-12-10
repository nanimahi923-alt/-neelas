# Security Specification & Payload Audit

## 1. Data Invariants
1. Every domain document in `/workspaces/{workspaceId}/{collection}/{docId}` MUST store `workspaceId` matching the `{workspaceId}` path variable and a valid document ID (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
2. Unauthenticated or unverified users (`request.auth == null` or `email_verified != true`) are denied all reads and writes.
3. Workspace ownership (`ownerUid`, `ownerEmail`) and `createdAt` are immutable after creation; `updatedAt` must equal `request.time`.
4. `staffUsers` (`role`, `pwHash`, `allowedTabs`, `active`) can ONLY be created, modified, or deleted by the Workspace Owner or Platform Admin (`nanimahi923@gmail.com`). Regular members cannot escalate privileges or alter `staffUsers`. Client owner `storekarsn@gmail.com` is scoped strictly to its KARRSN outlet and cannot create or read other outlets.
5. `auditLogs` are append-only for members and modifiable/deletable only by Admin.
6. Every list query enforces `resource.data.workspaceId == workspaceId` together with workspace membership verification (`isWorkspaceMember(workspaceId)`).

## 2. Adversarial Test Cases (Dirty Dozen Payloads)
1. Unauthenticated read on `/workspaces/main_kitchen/items/item_1` -> `PERMISSION_DENIED`.
2. Unverified email user writing a department -> `PERMISSION_DENIED`.
3. Cross-tenant ID spoofing: writing item into `/workspaces/ws_a/items/1` with `workspaceId: "ws_b"` -> `PERMISSION_DENIED`.
4. Path ID poisoning: creating doc ID longer than 128 chars or containing spaces/slashes -> `PERMISSION_DENIED`.
5. Shadow field injection: creating an item with extra unknown property `isVerified: true` -> `PERMISSION_DENIED`.
6. Role self-escalation: non-owner workspace member updating `/workspaces/ws_a/staffUsers/u1` with `role: "ADMIN"` -> `PERMISSION_DENIED`.
7. Workspace owner hijacking: non-admin updating `ownerUid` or `ownerEmail` on `/workspaces/ws_a` -> `PERMISSION_DENIED`.
8. Terminal/Audit tampering: non-admin updating or deleting `/workspaces/ws_a/auditLogs/log_1` -> `PERMISSION_DENIED`.
9. Oversized payload poisoning: injecting a 50KB `name` string into `/items/i1` -> `PERMISSION_DENIED`.
10. Timestamp spoofing: creating workspace or item with client-backdated `updatedAt` instead of `request.time` -> `PERMISSION_DENIED`.
11. Blanket query scraping: listing `/workspaces/ws_a/suppliers` as a signed-in user whose email is NOT in `allowedEmails` -> `PERMISSION_DENIED`.
12. Negative rate/qty injection: creating a purchase line with `qty <= 0` or `rate < 0` -> `PERMISSION_DENIED`.
