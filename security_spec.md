# Security Specification (`security_spec.md`)

## 1. Data Invariants

1. **Identity Integrity**: Every user-owned document (`UserPublicProfile`, `UserPrivateInfo`, `WishlistItem`, `SavedAddress`, `SupportInquiry`) must store the authenticated caller's `request.auth.uid` matching both the path variable (when nested under `/users/{userId}`) and the document's `uid` or `authorId` field.
2. **Email Verification Gate**: All authenticated writes and PII reads require `request.auth != null && request.auth.token.email_verified == true`.
3. **PII Isolation**: Private contact info (`email`, `phone`, `streetAddress`, `city`, `province`, `postalCode`) lives exclusively in `/users/{userId}/private/info` and `/users/{userId}/addresses/{addressId}`, readable only by the verified owner (`request.auth.uid == userId`) or verified Admin.
4. **Role Escalation Prevention**: Users cannot create, update, or delete `/admins/{userId}` unless they are already an authorized verified Admin (`isBootstrapAdmin()` / `isAdmin()`), and cannot inject `role`, `isAdmin`, or ghost fields into any collection (`keys().hasOnly(...)`).
5. **Terminal State Locking**: Once a `SupportInquiry` document transitions to `status == 'Resolved'`, non-admin users cannot edit it again (`existing().status != 'Resolved'`).
6. **Temporal Integrity**: `createdAt` must equal `request.time` on creation and remain immutable on update; `updatedAt` must equal `request.time` on creation and update.
7. **Path & Size Hardening**: All document IDs (`userId`, `productId`, `addressId`, `inquiryId`, `staffKey`) must match `^[a-zA-Z0-9_-]+$` and be `<= 128` chars. Every string and numeric field enforces explicit type and range checks matching `firebase-blueprint.json`.
8. **Staff Vault Isolation & Permanent Admin-Only Deletion**: `/staffAccounts/{staffKey}` stores persistent staff records (with HMAC-signed hashed credential tokens, never plaintext passwords). Verified Staff owners (`@gmail.com`) may read their own record, self-register strictly as active `'Staff'`, and update their own `fullName`/`credentialToken`/`updatedAt` (e.g., Settings password change) while active; strictly only verified Store Admin (`isAdmin()`) may list all staff, alter `role`/`status`/`username`/`email`, or delete any staff account.
9. **Read-Only Customer Store Contact & Public Gateway Settings**: `/storeSettings/public` exposes public storefront contact details, shipping mode/fees, and public GCash/BPI/COD display settings (zero secret keys) for single-document `get` by customers, while blocking `list`, `delete`, and any non-admin `create` or `update`.
10. **Persistent Public Store Catalog**: `/storeCatalog/{productId}` mirrors admin-managed catalog products including compressed `primaryImageUrl` (`<= 500000` chars), readable by customers when `status == 'Active'`, fully managed by Store Admin (`isAdmin()`), with verified active Staff permitted only to adjust `stockQty`, `status`, and `updatedAt`.
11. **Verified Active Staff Directory**: `/staffDirectory/{emailKey}` maps each staff member's normalized verified Gmail address (`email.lower().replace('[^a-z0-9_-]', '_')`) to their active status so Firestore rules verify active staff operators in `O(1)` without exposing full `/staffAccounts`.
12. **Split-Collection Order & Live Delivery Tracking**: Full order PII (`customerEmail`, `customerPhone`, `shippingAddress`, `customerName`) lives exclusively in `/orders/{orderNumber}` restricted to Store Admin, verified active Staff, or the verified order owner. Non-PII delivery telemetry (`orderTracking/{orderNumber}` containing `customerFirstName`, `cityProvinceLabel`, `landmarkLabel`, coordinates, and assigned rider telemetry) allows exact single-document `get` by valid `orderNumber` for cross-device live tracking while blocking collection scraping (`list`) and gating mutations to verified store operators.
13. **Public Store Categories & Brands**: `/storeCategories/{categoryId}` and `/storeBrands/{brandId}` contain non-PII storefront filter metadata readable by all visitors and mutated exclusively by verified Store Admin (`isAdmin()`).
14. **Payment Ledger Access & State Discipline**: `/payments/{paymentId}` stores payment and refund records readable only by Store Admin, active Staff, or the verified customer owner (`customerUid == request.auth.uid || customerEmail == request.auth.token.email.lower()`). Customers may only create initial `Pending` payment records for themselves; active Staff may only transition `Pending -> Paid`; only verified Store Admin (`isAdmin()`) may issue `Refunded`/`Partially Refunded` updates or delete payment docs.
15. **Immutable Inventory Audit Logs**: `/inventoryLogs/{logId}` records stock adjustments strictly for Store Admin and active Staff (`isStoreOperator()`), forbidding any `update` or `delete` operations.
16. **Staff Support Inquiry Resolution**: Verified active Staff (`isActiveStaff()`) may list, read, and update strictly `status` and `updatedAt` on `/inquiries/{inquiryId}` to manage support queues alongside Store Admin.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)

1. **Unverified Email Admin Spoof**: `email == 'ivanbacrang04@gmail.com'`, `email_verified == false` attempting `get /inquiries/inq_1` or `write /storeCatalog/prod_1`.
2. **Self-Promotion to Admin**: Verified customer (`uid: 'cust_1'`) creating `/admins/cust_1` with `{ uid: 'cust_1', email: 'cust@example.com', role: 'Admin', createdAt: serverTimestamp }`.
3. **Shadow / Ghost Field Injection (Create)**: Verified customer creating `/users/cust_1/profile/public` with extra `{ isAdmin: true }` field.
4. **Shadow / Ghost Field Injection (Update)**: Verified customer updating `/inquiries/inq_1` with `{ status: 'Resolved' }` or extra `{ priority: 'urgent' }`.
5. **UID Spoofing**: Verified customer `cust_1` creating `/users/cust_1/wishlist/prod_1` with `uid: 'cust_2'`.
6. **Cross-Tenant PII Read**: Verified customer `cust_1` attempting `get /users/cust_2/private/info` or `get /users/cust_2/addresses/addr_1`.
7. **Blanket List Query Scraping**: Verified customer `cust_1` calling `list /inquiries` or unfiltered `list /staffAccounts`.
8. **ID Poisoning**: Verified customer attempting `set /users/cust_1/wishlist/invalid..$$id` (`!isValidId`).
9. **Resource Exhaustion (1MB String)**: Verified customer sending 2,500-char `subject` (`maxLength: 160`) in `/inquiries/inq_2`.
10. **Client-Forged Timestamp**: Verified customer creating `/users/cust_1/addresses/addr_1` with `createdAt: Timestamp(2020-01-01)` instead of `request.time`.
11. **Immortal Field Mutation**: Verified customer updating `/users/cust_1/private/info` with changed `createdAt` or `uid`.
12. **Terminal State Bypass**: Verified customer attempting to edit `/inquiries/inq_1` after `existing().status == 'Resolved'`.
13. **Unauthorized Staff Vault Access**: Unrelated non-admin user attempting `get`, `list`, `create`, `update`, or `delete` on `/staffAccounts/staff_maria` (or Staff attempting `delete` or `role`/`status` escalation on their own record).
14. **Customer Store Settings Tampering**: Non-admin user attempting `create`, `update`, `delete`, or collection `list` on `/storeSettings/public`.
15. **Oversized Catalog Image Poisoning**: Admin or user attempting to write `primaryImageUrl` > `500000` bytes or ghost field into `/storeCatalog/prod_1`.
16. **Cross-Tenant Full Order PII Read**: Verified customer `cust_1` attempting `get /orders/DTB-2026-OTHER` belonging to another customer.
17. **Blanket Order List Scraping**: Unauthenticated or non-operator user calling `list /orders` or `list /orderTracking`.
18. **Customer Tracking GPS Hijack**: Verified customer attempting `update /orderTracking/DTB-2026-123` to overwrite `riderLat`, `riderStatus`, or `orderStatus`.
19. **Fake Staff Directory Self-Promotion**: Unregistered verified customer creating `/staffDirectory/cust_at_gmail_com` without an existing `/staffAccounts/{staffKey}` doc or attempting to set `role: 'Sales Staff'`.
20. **Out-of-Bounds Coordinate Injection**: Store operator attempting to write `riderLat: 95` or `riderLng: 210` outside `[-90, 90]` / `[-180, 180]`.
21. **Customer Self-Approved Payment Spoof**: Verified customer `cust_1` attempting `create /payments/pay_1` with `status: 'Paid'` or updating `/payments/pay_1` to `'Paid'`.
22. **Staff Unauthorized Refund or Price Mutation**: Active Staff attempting to refund `/payments/pay_1` or overwrite `priceCentavos` / `name` on `/storeCatalog/prod_1`.
23. **Inventory Audit Log Tampering**: Any user or operator attempting `update` or `delete` on `/inventoryLogs/log_1`.
24. **Non-Admin Category/Brand Mutation**: Verified customer or active Staff attempting `create`, `update`, or `delete` on `/storeCategories/1` or `/storeBrands/1`.

