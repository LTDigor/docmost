import { User } from '@docmost/db/types/entity.types';
import { UserRole } from '../../common/helpers/types/permission';
import { McpRequestContext } from './mcp.types';

export function isWorkspaceAdmin(user: Pick<User, 'role'>): boolean {
  return user.role === UserRole.OWNER || user.role === UserRole.ADMIN;
}

/**
 * The role is re-checked on every request, so a write token stops writing as
 * soon as its owner is no longer a workspace admin.
 */
export function canWriteWithToken(context: McpRequestContext): boolean {
  return context.token?.canWrite === true && isWorkspaceAdmin(context.user);
}
