import {
  useMutation,
  type MutateOptions,
  type UseMutationOptions,
  type UseMutationResult,
} from "@tanstack/react-query";
import { apiClient } from "@/api/apiClient";
import { useCallback } from "react";

export type SessionMutationVariables<T> = { variables: T; generation: number };
const isCurrent = (generation: number) => generation === apiClient.getSessionGeneration();

export class MutationSessionChangedError extends Error {
  constructor() { super("The session changed while this request was in progress."); this.name = "MutationSessionChangedError"; }
}
const assertCurrent = (generation: number) => { if (!isCurrent(generation)) throw new MutationSessionChangedError(); };

/** The envelope is captured at invocation, before Query's asynchronous onMutate/cache callbacks. */
export function sessionMutationOptions<TData, TError, TVariables, TContext>(
  options: UseMutationOptions<TData, TError, TVariables, TContext>,
): UseMutationOptions<TData, TError, SessionMutationVariables<TVariables>, TContext> {
  return {
    ...options,
    retry: options.retry ?? false,
    mutationFn: async (owned, context) => {
      assertCurrent(owned.generation);
      if (!options.mutationFn) throw new Error("No mutationFn found");
      const data = await options.mutationFn(owned.variables, context);
      assertCurrent(owned.generation);
      return data;
    },
    onMutate: (owned, context) => {
      assertCurrent(owned.generation);
      return options.onMutate?.(owned.variables, context);
    },
    onSuccess: (data, owned, result, context) => {
      if (isCurrent(owned.generation)) return options.onSuccess?.(data, owned.variables, result, context);
    },
    onError: (error, owned, result, context) => {
      if (isCurrent(owned.generation)) return options.onError?.(error, owned.variables, result, context);
    },
    onSettled: (data, error, owned, result, context) => {
      if (isCurrent(owned.generation)) return options.onSettled?.(data, error, owned.variables, result, context);
    },
  };
}

export function sessionMutationCallbacks<TData, TError, TVariables, TContext>(input?: MutateOptions<TData, TError, TVariables, TContext>): MutateOptions<TData, TError, SessionMutationVariables<TVariables>, TContext> {
  return {
    onSuccess: (data, owned, context, mutationContext) => {
      if (isCurrent(owned.generation)) input?.onSuccess?.(data, owned.variables, context, mutationContext);
    },
    onError: (error, owned, context, mutationContext) => {
      if (isCurrent(owned.generation)) input?.onError?.(error, owned.variables, context, mutationContext);
    },
    onSettled: (data, error, owned, context, mutationContext) => {
      if (isCurrent(owned.generation)) input?.onSettled?.(data, error, owned.variables, context, mutationContext);
    },
  };
}

export function useSessionMutation<TData = unknown, TError = Error, TVariables = void, TContext = unknown>(
  options: UseMutationOptions<TData, TError, TVariables, TContext>,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const result = useMutation(sessionMutationOptions(options));
  const mutate = useCallback((variables: TVariables, input?: MutateOptions<TData, TError, TVariables, TContext>) => {
    result.mutate({ variables, generation: apiClient.getSessionGeneration() }, sessionMutationCallbacks(input));
  }, [result.mutate]);
  const mutateAsync = useCallback(async (variables: TVariables, input?: MutateOptions<TData, TError, TVariables, TContext>) => {
    const generation = apiClient.getSessionGeneration();
    const data = await result.mutateAsync({ variables, generation }, sessionMutationCallbacks(input));
    assertCurrent(generation);
    return data;
  }, [result.mutateAsync]);
  const current = result.variables === undefined || isCurrent(result.variables.generation);
  return {
    ...result,
    ...(!current ? { status: "idle", isIdle: true, isSuccess: false, isPending: false, isError: false,
      data: undefined, error: null, context: undefined, submittedAt: 0 } : {}),
    variables: current ? result.variables?.variables : undefined,
    mutate,
    mutateAsync,
  } as UseMutationResult<TData, TError, TVariables, TContext>;
}
