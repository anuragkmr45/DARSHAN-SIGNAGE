import { useSessionMutation as useMutation } from "@/hooks/useSessionMutation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { usersApi, type UpdateUserPayload } from "@/api/domains/users";
import { ApiError } from "@/api/apiClient";
import type { RoleId } from "@/api/types";
import { mapUsersErrorToUx } from "@/lib/usersErrors";
import { applyMutationEffects } from "@/api/mutationEffects";

type UseUsersApiOptions = {
    usersPage?: number;
    usersLimit?: number;
    usersSearch?: string;
    invitationsPage?: number;
    invitationsLimit?: number;
    invitationsSearch?: string;
    enableInvitations?: boolean;
};

export const useUsersApi = ({
    usersPage = 1,
    usersLimit = 100,
    usersSearch = "",
    invitationsPage = 1,
    invitationsLimit = 100,
    invitationsSearch = "",
    enableInvitations = true,
}: UseUsersApiOptions = {}) => {
    const queryClient = useQueryClient();
    const { toast } = useToast();

    /* ============================
       Queries
    ============================ */

    const listUsers = useQuery({
        queryKey: ["users", usersPage, usersLimit, usersSearch],
        queryFn: ({ signal }) => usersApi.list({ page: usersPage, limit: usersLimit, search: usersSearch || undefined }, signal),
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: 0, // always refetch when invalidated
        placeholderData: (previousData) => previousData,
    });

    const listInvitations = useQuery({
        queryKey: ["invitations", invitationsPage, invitationsLimit, invitationsSearch],
        queryFn: ({ signal }) =>
            usersApi.listInvitations({
                status: "pending,expired",
                page: invitationsPage,
                limit: invitationsLimit,
                email: invitationsSearch || undefined,
            }, signal),
        enabled: enableInvitations,
        retry: false,
        refetchOnWindowFocus: false,
        staleTime: 0,
        placeholderData: (previousData) => previousData,
    });

    /* ============================
       Mutations
    ============================ */

    const createUser = useMutation({
        mutationFn: (payload: {
            email: string;
            password: string;
            first_name: string;
            last_name: string;
            role_id: RoleId;
            department_id?: string;
            additional_department_ids?: string[];
        }) => usersApi.create(payload),
        retry: false,
        onSuccess: async () => {
            const result = await applyMutationEffects(queryClient, { domain: "user" });

            toast({
                title: "User created",
                description: result.refreshed ? "The user has been successfully created." : "User saved. Active data could not refresh; reload the data.",
            });
        },
        onError: (error: Error | ApiError) => {
            const ux = mapUsersErrorToUx(error, "Failed to create user");
            toast({
                title: ux.title,
                description: ux.message,
                variant: "destructive",
            });
        },
    });

    const inviteUser = useMutation({
        mutationFn: (payload: {
            email: string;
            role_id: RoleId;
            department_id?: string;
            additional_department_ids?: string[];
        }) => usersApi.invite(payload),
        retry: false,
        onSuccess: async () => {
            const result = await applyMutationEffects(queryClient, { domain: "invitation" });

            toast({
                title: "Invitation created",
                description: result.refreshed ? "Share the activation code shown in the next window." : "Invitation saved. Active data could not refresh; reload the data.",
            });
        },
        onError: (error: Error | ApiError) => {
            const ux = mapUsersErrorToUx(error, "Failed to create invitation");
            toast({
                title: ux.title,
                description: ux.message,
                variant: "destructive",
            });
        },
    });

    const updateUser = useMutation({
        mutationFn: ({
            userId,
            payload,
        }: {
            userId: string;
            payload: UpdateUserPayload;
        }) => usersApi.update(userId, payload),
        retry: false,
        onSuccess: async () => {
            const result = await applyMutationEffects(queryClient, { domain: "user" });

            toast({
                title: "User updated",
                description: result.refreshed ? "The user has been successfully updated." : "User saved. Active data could not refresh; reload the data.",
            });
        },
        onError: (error: Error | ApiError) => {
            const ux = mapUsersErrorToUx(error, "Failed to update user");
            toast({
                title: ux.title,
                description: ux.message,
                variant: "destructive",
            });
        },
    });

    const deleteUser = useMutation({
        mutationFn: (userId: string) => usersApi.remove(userId),
        retry: false,
        onSuccess: async () => {
            const result = await applyMutationEffects(queryClient, { domain: "user" });

            toast({
                title: "User deleted",
                description: result.refreshed ? "The user has been successfully deleted." : "User deleted. Active data could not refresh; reload the data.",
                variant: "destructive",
            });
        },
        onError: (error: Error | ApiError) => {
            const ux = mapUsersErrorToUx(error, "Failed to delete user");
            toast({
                title: ux.title,
                description: ux.message,
                variant: "destructive",
            });
        },
    });

    return {
        listUsers,
        listInvitations,
        createUser,
        inviteUser,
        updateUser,
        deleteUser,
    };
};
