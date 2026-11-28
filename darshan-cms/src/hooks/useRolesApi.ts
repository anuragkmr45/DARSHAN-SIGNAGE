import { useSessionMutation as useMutation } from "@/hooks/useSessionMutation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { rolesApi } from "@/api/domains/roles";
import { permissionsApi } from "@/api/domains/permissions";
import { queryKeys } from "@/api/queryKeys";
import { useToast } from "@/hooks/use-toast";
import { applyMutationEffects } from "@/api/mutationEffects";
import type { RolePayload, RoleListParams } from "@/api/domains/roles";

export const useRolesList = (params?: RoleListParams) =>
  useQuery({
    queryKey: params ? queryKeys.roles(params) : ["roles", "all"],
    queryFn: ({ signal }) => params ? rolesApi.list(params, signal) : rolesApi.listAll(signal),
    retry: false,
    staleTime: 60_000,
  });

export const useRole = (roleId?: string) =>
  useQuery({
    queryKey: queryKeys.role(roleId),
    queryFn: ({ signal }) => rolesApi.getById(roleId!, signal),
    enabled: Boolean(roleId),
    staleTime: 60_000,
  });

export const usePermissionsMetadata = () =>
  useQuery({
    queryKey: queryKeys.permissionsMetadata,
    queryFn: permissionsApi.metadata,
    retry: false,
    staleTime: 300_000,
  });

export const useRolesApi = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const createRole = useMutation({
    retry: false,
    mutationFn: (payload: RolePayload) => rolesApi.create(payload),
    onSuccess: async () => {
      const result = await applyMutationEffects(queryClient, { domain: "role" });
      toast({ title: "Role created", description: result.refreshed ? "The role has been created successfully." : "Role saved. Active data could not refresh; reload the data." });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to create role",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const updateRole = useMutation({
    retry: false,
    mutationFn: ({ roleId, payload }: { roleId: string; payload: RolePayload }) =>
      rolesApi.update(roleId, payload),
    onSuccess: async (_data, variables) => {
      const result = await applyMutationEffects(queryClient, { domain: "role", id: variables.roleId });
      toast({ title: "Role updated", description: result.refreshed ? "The role has been updated successfully." : "Role saved. Active data could not refresh; reload the data." });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to update role",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const deleteRole = useMutation({
    retry: false,
    mutationFn: (roleId: string) => rolesApi.remove(roleId),
    onSuccess: async () => {
      const result = await applyMutationEffects(queryClient, { domain: "role" });
      toast({ title: "Role deleted", description: result.refreshed ? "The role has been deleted." : "Role deleted. Active data could not refresh; reload the data." });
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to delete role",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  return { createRole, updateRole, deleteRole };
};
