/**
 * Security Rules Payload & Invariant Specification Tests (Phase 0 TDD)
 * Validates that every schema boundary, immutability rule, and "Dirty Dozen"
 * adversarial payload aligns with firebase-blueprint.json & firestore.rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  targetPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED';
  reason: string;
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unverified Email Admin Spoof',
    targetPath: '/storeCatalog/prod_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'request.auth.token.email_verified must be true',
  },
  {
    id: 2,
    name: 'Customer Self-Promotion in /admins',
    targetPath: '/admins/cust_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'Only verified bootstrap admin can create admin records',
  },
  {
    id: 3,
    name: 'Ghost Field on UserPublicProfile Create',
    targetPath: '/users/cust_1/profile/public',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'keys().hasOnly(...) rejects unapproved fields like isAdmin',
  },
  {
    id: 4,
    name: 'Non-Admin Status Escalation on SupportInquiry Update',
    targetPath: '/inquiries/inq_1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    reason: 'Authors can only update subject/message/updatedAt while not Resolved',
  },
  {
    id: 5,
    name: 'Wishlist UID Spoofing',
    targetPath: '/users/cust_1/wishlist/prod_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'incoming().uid must strictly equal request.auth.uid',
  },
  {
    id: 6,
    name: 'Cross-Tenant Private PII Read',
    targetPath: '/users/cust_2/private/info',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    reason: 'Only verified owner or verified admin can read /private/info',
  },
  {
    id: 7,
    name: 'Unfiltered List Query on Inquiries',
    targetPath: '/inquiries',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    reason: 'allow list requires resource.data.authorId == request.auth.uid or bootstrap admin',
  },
  {
    id: 8,
    name: 'Malformed Document ID Poisoning',
    targetPath: '/users/cust_1/wishlist/bad..id$$',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'isValidId enforces ^[a-zA-Z0-9_-]+$ and length <= 128',
  },
  {
    id: 9,
    name: 'Oversized Subject String Overflow',
    targetPath: '/inquiries/inq_2',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'subject.size() must be between 2 and 160',
  },
  {
    id: 10,
    name: 'Client-Forged Timestamp on Address Create',
    targetPath: '/users/cust_1/addresses/addr_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'createdAt and updatedAt must equal request.time',
  },
  {
    id: 11,
    name: 'Immutable createdAt Mutation on Update',
    targetPath: '/users/cust_1/private/info',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    reason: 'createdAt and uid must remain identical to existing()',
  },
  {
    id: 12,
    name: 'Editing Terminal Resolved SupportInquiry',
    targetPath: '/inquiries/inq_resolved',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    reason: 'Non-admin updates are blocked when existing().status == Resolved',
  },
  {
    id: 13,
    name: 'Unrelated Non-Admin Read or Mutation on StaffAccountRecord Vault',
    targetPath: '/staffAccounts/staff_maria',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    reason: 'Only verified store admin (isAdmin) or the verified Gmail Staff owner (existing().email == request.auth.token.email) may read /staffAccounts',
  },
  {
    id: 14,
    name: 'Non-Admin Mutation on Public StoreContactSettings',
    targetPath: '/storeSettings/public',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    reason: 'Customers have read-only single-doc get access; only verified Store Admin can modify /storeSettings/public',
  },
  {
    id: 15,
    name: 'Oversized Catalog Image or Ghost Field Injection',
    targetPath: '/storeCatalog/prod_1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    reason: 'isValidStoreCatalogItem enforces primaryImageUrl.size() <= 500000 and strict keys().hasOnly',
  },
  {
    id: 16,
    name: 'Staff Self-Delete Denial on StaffAccountRecord',
    targetPath: '/staffAccounts/staff_maria',
    operation: 'delete',
    expected: 'PERMISSION_DENIED',
    reason: 'Staff accounts stay permanent until deleted strictly by verified Store Admin (isAdmin())',
  },
  {
    id: 17,
    name: 'Staff Role or Status Escalation on Own StaffAccountRecord',
    targetPath: '/staffAccounts/staff_maria',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    reason: 'Verified Staff owner may only update fullName, credentialToken, and updatedAt while role, status, username, and email remain immutable',
  },
];
