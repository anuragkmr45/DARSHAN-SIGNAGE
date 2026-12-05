import { canReferenceContentResource, normalizeContentOwnerScope, type ContentOwnedResource, type ContentOwnerScope } from '@/rbac/content-ownership';
import { AppError } from '@/utils/app-error';

type NewOwnership = { owner_scope: ContentOwnerScope; owner_department_id: string | null };

/** Explicit new drafts only, after the route authorizes reading the reference.
 * Preserve narrower ordinary defaults and never mutate or broaden the child. */
export function narrowAuthoringOwnership(ordinary: NewOwnership, reference: ContentOwnedResource): NewOwnership {
  if (canReferenceContentResource({ id: 'new-authoring-draft', ...ordinary }, reference)) return ordinary;
  // Different department scopes are not subsets of each other. A scoped
  // author must not acquire a new write scope merely by reading that child.
  if (ordinary.owner_scope !== 'ORGANIZATION') {
    throw AppError.badRequest('The selected content is outside this draft\'s ownership scope.');
  }
  const scope = normalizeContentOwnerScope(reference.owner_scope);
  if (scope === 'DEPARTMENT' && !reference.owner_department_id) {
    throw AppError.badRequest('The selected content has no valid ownership department.');
  }
  return { owner_scope: scope, owner_department_id: scope === 'DEPARTMENT' ? reference.owner_department_id! : null };
}
