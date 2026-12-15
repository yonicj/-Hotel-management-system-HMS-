import { AxiosInstance } from 'axios';

export interface PermissionItem {
  id: string;
  resource: string;
  action: string;
  description?: string | null;
}

export interface RolePermissionLink {
  roleId: string;
  permissionId: string;
  permission: PermissionItem;
}

export interface RoleItem {
  id: string;
  name: string;
  description?: string | null;
  isEditable: boolean;
  rolePermissions: RolePermissionLink[];
}

export const createRolesApi = (client: AxiosInstance) => ({
  listRoles: async (): Promise<RoleItem[]> => {
    const res = await client.get('/roles');
    return res.data?.data ?? res.data;
  },
  listPermissions: async (): Promise<PermissionItem[]> => {
    const res = await client.get('/permissions');
    return res.data?.data ?? res.data;
  },
  updateRolePermissions: async (
    roleId: string,
    payload: { permissionIds?: string[]; permissions?: string[] }
  ): Promise<RoleItem> => {
    const res = await client.put(`/roles/${roleId}/permissions`, payload);
    return res.data?.data ?? res.data;
  },
});
