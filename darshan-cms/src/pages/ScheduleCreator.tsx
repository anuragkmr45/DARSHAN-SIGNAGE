import { useState, useEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ChevronLeft, ChevronRight, Check, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useSafeMutation } from "@/hooks/useSafeMutation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { applyMutationEffects } from "@/api/mutationEffects";
import { ApiError, apiClient } from "@/api/apiClient";
import { presentationsApi } from "@/api/domains/presentations";
import { schedulesApi } from "@/api/domains/schedules";
import { scheduleRequestsApi } from "@/api/domains/scheduleRequests";
import { scheduleReservationsApi } from "@/api/domains/scheduleReservations";
import { screensApi } from "@/api/domains/screens";
import { queryKeys } from "@/api/queryKeys";
import type {
  ReservationConflictItem,
  ScheduleItemPayload,
  PresentationSlotPayload,
} from "@/api/types";
import { formatLocalDateTime, resolveQuickPresetRange, type ScheduleQuickPresetId } from "@/lib/scheduleQuickPresets";
import { buildPresentationSlotPayloads, normalizeRestoredSlotMedia } from "@/lib/scheduleCreatorState";
import { canCreateScheduleFlow } from "@/lib/scheduleAccess";
import { browserScheduleTimeZone } from "@/lib/scheduleTimeZone";
import { useAuthorization } from "@/hooks/useAuthorization";
import { useAppSelector } from "@/store/hooks";
import { loadScheduleReuseDraft, type ScheduleReuseMode } from "@/lib/scheduleReuse";
import { currentScheduleAvailability, scheduleAvailabilityKey } from "@/lib/scheduleAvailability";

import { StepLayoutSelect } from "@/components/schedule-creator/StepLayoutSelect";
import { StepMediaAssign } from "@/components/schedule-creator/StepMediaAssign";
import { StepScreenSelect, type TargetSelectionValidation } from "@/components/schedule-creator/StepScreenSelect";
import { StepScheduleDetails } from "@/components/schedule-creator/StepScheduleDetails";
import { StepReview, LayoutPreview } from "@/components/schedule-creator/StepReview";

import type { Layout } from "@/pages/Layouts";

// ─────────────────────────────────────────────────────────────────────────────
// Types for wizard state
// ─────────────────────────────────────────────────────────────────────────────

export interface SlotMedia {
  clientItemId: string;
  slotId: string;
  mediaId: string;
  mediaName: string;
  mediaType: "IMAGE" | "VIDEO" | "DOCUMENT" | "WEBPAGE";
  mediaThumbnail?: string;
  mediaUrl?: string | null;
  mediaContentType?: string | null;
  order: number;
  durationSeconds: number;
  fitMode: "cover" | "contain";
  audioEnabled: boolean;
  loopEnabled: boolean;
  pageNumber?: number;
  pageCount?: number | null;
}

export interface ScheduleWizardState {
  // Step 1: Layout
  selectedLayout: Layout | null;
  presentationId?: string | null;
  presentationLayoutId?: string | null;
  presentationSlotSyncKey?: string | null;
  presentationSlotSyncPresentationId?: string | null;

  // Step 2: Media assignments per slot
  slotMedia: SlotMedia[];

  // Step 3: Screen/Group selection
  selectedScreenIds: string[];
  selectedGroupIds: string[];

  // Step 4: Schedule details
  scheduleId?: string | null;
  scheduleSyncKey?: string | null;
  scheduleItemSyncKey?: string | null;
  scheduleItemSyncScheduleId?: string | null;
  scheduleName: string;
  scheduleDescription: string;
  timezone: string;
  startAt: string;
  endAt: string;
  priority: number;

  // Step 5: Notes for approval
  approvalNotes: string;
}

type ScheduleCreatorLocationState = {
  step?: number;
  restoreDraft?: boolean;
};

const STEPS = [
  { id: 1, label: "Layout" },
  { id: 2, label: "Media" },
  { id: 3, label: "Screens" },
  { id: 4, label: "Schedule" },
  { id: 5, label: "Review" },
];

const initialState: ScheduleWizardState = {
  selectedLayout: null,
  presentationId: null,
  presentationLayoutId: null,
  presentationSlotSyncKey: null,
  presentationSlotSyncPresentationId: null,
  slotMedia: [],
  selectedScreenIds: [],
  selectedGroupIds: [],
  scheduleId: null,
  scheduleSyncKey: null,
  scheduleItemSyncKey: null,
  scheduleItemSyncScheduleId: null,
  scheduleName: "",
  scheduleDescription: "",
  timezone: browserScheduleTimeZone(),
  startAt: "",
  endAt: "",
  priority: 0,
  approvalNotes: "",
};

const formatConflictLabel = (conflict: ReservationConflictItem) => {
  const stateLabel = conflict.state.toLowerCase();
  const ownerLabel = conflict.owned_by_current_user ? "you" : "another user";
  const start = new Date(conflict.conflict_start_at);
  const end = new Date(conflict.conflict_end_at);
  const windowLabel =
    Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())
      ? `${conflict.conflict_start_at} to ${conflict.conflict_end_at}`
      : `${start.toLocaleString()} to ${end.toLocaleString()}`;
  const expiryLabel = conflict.hold_expires_at
    ? ` Hold expires ${new Date(conflict.hold_expires_at).toLocaleString()}.`
    : "";
  return `${conflict.screen_name} already has a ${stateLabel} reservation owned by ${ownerLabel} for ${windowLabel}.${expiryLabel}`;
};

export default function ScheduleCreator() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const authorization = useAuthorization();
  const [currentStep, setCurrentStep] = useState(1);
  const [wizardState, setWizardState] = useState<ScheduleWizardState>(initialState);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [hasRestored, setHasRestored] = useState(false);
  const [targetValidation, setTargetValidation] = useState<TargetSelectionValidation | null>(null);
  const [appliedQuickPreset, setAppliedQuickPreset] = useState<{ id: ScheduleQuickPresetId; startAt: string; endAt: string } | null>(null);
  const currentUserId = useAppSelector(state => state.auth.user?.id);
  const sessionGeneration = apiClient.getSessionGeneration();
  const routeOwner = useRef({ active: true, key: location.key });
  routeOwner.current.key = location.key;
  useEffect(() => { routeOwner.current.active = true; return () => { routeOwner.current.active = false; }; }, []);
  const currentIntent = useRef("");
  currentIntent.current = JSON.stringify({ step: currentStep, route: location.key, user: currentUserId,
    layout: wizardState.selectedLayout?.id, media: wizardState.slotMedia,
    screens: wizardState.selectedScreenIds, groups: wizardState.selectedGroupIds,
    targetValidation: currentStep === 3 ? targetValidation : null,
    name: wizardState.scheduleName, description: wizardState.scheduleDescription,
    timezone: wizardState.timezone, start: wizardState.startAt, end: wizardState.endAt,
    priority: wizardState.priority, notes: wizardState.approvalNotes });
  const draftOwner = useRef(currentUserId);
  useEffect(() => {
    if (draftOwner.current === currentUserId) return;
    draftOwner.current = currentUserId;
    seededReuse.current = null;
    setWizardState(initialState);
    setCurrentStep(1);
    setHasRestored(false);
  }, [currentUserId]);
  const reuseParams = new URLSearchParams(location.search);
  const reuseId = reuseParams.get("from");
  const reuseMode: ScheduleReuseMode = "reschedule";
  const reuseKey = reuseId ? `${currentUserId}:${sessionGeneration}:${reuseId}:${reuseMode}` : null;
  const seededReuse = useRef<string | null>(null);
  const reuseQuery = useQuery({
    queryKey: ["schedule-reuse", currentUserId, sessionGeneration, reuseId, reuseMode],
    queryFn: ({ signal }) => loadScheduleReuseDraft(reuseId!, reuseMode as ScheduleReuseMode, signal),
    enabled: Boolean(reuseId && currentUserId && canCreateScheduleFlow(authorization.can)),
    retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (!reuseKey || !reuseQuery.data || reuseQuery.isFetching || reuseQuery.isError || !reuseQuery.isSuccess || seededReuse.current === reuseKey) return;
    seededReuse.current = reuseKey;
    setWizardState({ ...initialState, ...reuseQuery.data });
    setCurrentStep(3);
    setHasRestored(true);
  }, [reuseKey, reuseQuery.data, reuseQuery.isFetching, reuseQuery.isError, reuseQuery.isSuccess]);
  const draftStorageKey = `scheduleCreatorDraft:${currentUserId ?? "anonymous"}`;
  const [monotonicNow, setMonotonicNow] = useState(() => performance.now());

  const isScheduleStep = currentStep === 4;
  const isReviewStep = currentStep === 5;
  const isTimingStep = isScheduleStep || isReviewStep;

  useEffect(() => {
    if (!isTimingStep) return;
    setMonotonicNow(performance.now());
    const timer = window.setInterval(() => setMonotonicNow(performance.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isTimingStep]);

  const reservationPreviewEnabled =
    isTimingStep &&
    (wizardState.selectedScreenIds.length > 0 || wizardState.selectedGroupIds.length > 0) &&
    wizardState.startAt !== "" &&
    wizardState.endAt !== "";

  const reservationPayload = useMemo(() => ({
    start_at: formatScheduleTimestamp(wizardState.startAt),
    end_at: formatScheduleTimestamp(wizardState.endAt),
    screen_ids: [...new Set(wizardState.selectedScreenIds)].sort(),
    screen_group_ids: [...new Set(wizardState.selectedGroupIds)].sort(),
  }), [wizardState.startAt, wizardState.endAt, wizardState.selectedScreenIds, wizardState.selectedGroupIds]);
  const availabilityKey = scheduleAvailabilityKey(reservationPayload);
  const currentAvailabilityKey = useRef(availabilityKey);
  currentAvailabilityKey.current = availabilityKey;

  const reservationPreviewQuery = useQuery({
    queryKey: queryKeys.scheduleReservationsPreview(reservationPayload),
    queryFn: async ({ signal }) => ({
      data: await scheduleReservationsApi.preview(reservationPayload, signal),
      draftKey: availabilityKey,
      sampledMonotonicMs: performance.now(),
      checkedAt: new Date().toISOString(),
    }),
    enabled: reservationPreviewEnabled,
    staleTime: 15_000,
    refetchInterval: isTimingStep ? 30_000 : false,
    refetchOnMount: "always",
    refetchOnWindowFocus: true,
  });
  const { refetch: refetchReservationPreview } = reservationPreviewQuery;

  useEffect(() => {
    if (isReviewStep && reservationPreviewEnabled) {
      void refetchReservationPreview();
    }
  }, [isReviewStep, reservationPreviewEnabled, refetchReservationPreview]);

  const scheduleTimingValidation = useMemo(() => {
    const errors: string[] = [];
    const preview = currentScheduleAvailability(reservationPreviewQuery.data, availabilityKey, performance.now());
    const serverNowMs = preview?.serverNowMs ?? Number.NaN;
    const startMs = wizardState.startAt ? new Date(wizardState.startAt).getTime() : NaN;
    const endMs = wizardState.endAt ? new Date(wizardState.endAt).getTime() : NaN;

    if (wizardState.startAt && Number.isNaN(startMs)) {
      errors.push("Start time is invalid.");
    }
    if (wizardState.endAt && Number.isNaN(endMs)) {
      errors.push("End time is invalid.");
    }
    if (wizardState.startAt && Number.isFinite(startMs) && formatLocalDateTime(new Date(startMs)) !== wizardState.startAt.slice(0, 16)) {
      errors.push("Start time does not exist in the browser's timezone.");
    }
    if (wizardState.endAt && Number.isFinite(endMs) && formatLocalDateTime(new Date(endMs)) !== wizardState.endAt.slice(0, 16)) {
      errors.push("End time does not exist in the browser's timezone.");
    }
    if (wizardState.startAt && !Number.isNaN(startMs) && Number.isFinite(serverNowMs) && startMs <= serverNowMs) {
      errors.push("Start time must be in the future.");
    }
    if (
      wizardState.startAt &&
      wizardState.endAt &&
      !Number.isNaN(startMs) &&
      !Number.isNaN(endMs) &&
      endMs <= startMs
    ) {
      errors.push("End time must be after the start time.");
    }

    const isChecking = isTimingStep ? reservationPreviewQuery.isFetching : false;
    const reservationConflicts = preview?.reservation_conflicts ?? [];
    if (preview && preview.resolved_screen_ids.length === 0) {
      errors.push("The selected audience has no usable screens. Select a screen or a non-empty group.");
    }
    if (reservationConflicts.length > 0) {
      errors.push(...reservationConflicts.map(formatConflictLabel));
    }
    const previewAvailable = !reservationPreviewQuery.isError && !reservationPreviewQuery.isPaused && preview;
    if (isTimingStep && reservationPreviewEnabled && !isChecking && !previewAvailable) {
      errors.push("Availability is not current. Your draft is preserved; checking will resume automatically when connected.");
    }

    return {
      errors,
      isChecking,
      isValid: errors.length === 0 && !isChecking,
      checkedAt: previewAvailable && !isChecking ? preview.checkedAt : undefined,
    };
  }, [
    wizardState.startAt,
    wizardState.endAt,
    isTimingStep,
    reservationPreviewEnabled,
    reservationPreviewQuery.data,
    reservationPreviewQuery.isError,
    reservationPreviewQuery.isFetching,
    reservationPreviewQuery.isPaused,
    availabilityKey,
    monotonicNow,
  ]);

  const applyQuickPreset = (preset: ScheduleQuickPresetId) => {
    if (wizardState.selectedScreenIds.length === 0 && wizardState.selectedGroupIds.length === 0) {
      toast({
        title: "Select targets first",
        description: "Choose at least one screen or group before using quick presets.",
        variant: "destructive",
      });
      return;
    }

    if (scheduleTimingValidation.isChecking) {
      toast({
        title: "Checking availability",
        description: "The current availability check is finishing. The form will update automatically.",
      });
      return;
    }

    const resolved = resolveQuickPresetRange(preset, [], new Date());
    if (!resolved) {
      toast({
        title: "Preset unavailable",
        description: "That calendar window cannot provide a valid future start. Choose future times manually.",
        variant: "destructive",
      });
      return;
    }

    updateState({
      startAt: resolved.startAt,
      endAt: resolved.endAt,
      scheduleId: null,
      scheduleSyncKey: null,
      scheduleItemSyncKey: null,
      scheduleItemSyncScheduleId: null,
    });
    setAppliedQuickPreset({ id: preset, ...resolved });
  };

  const refreshSavedDraft = async (domain: "presentation" | "schedule") => {
    const expectedGeneration = apiClient.getSessionGeneration();
    const owner = routeOwner.current.key;
    const result = await applyMutationEffects(queryClient, { domain, expectedGeneration });
    if (expectedGeneration !== apiClient.getSessionGeneration() || !routeOwner.current.active || routeOwner.current.key !== owner) return;
    if (!result.refreshed) toast({ title: "Draft changes saved", description: "Some current views could not update. Your saved draft is preserved." });
  };

  const createPresentationMutation = useSafeMutation(
    {
      mutationFn: (payload: { name: string; description?: string; layout_id: string; scope_to_layout: true }) =>
        presentationsApi.create(payload),
      onSuccess: () => refreshSavedDraft("presentation"),
    },
    "Unable to create presentation."
  );

  const createPresentationSlotsMutation = useSafeMutation(
    {
      mutationFn: async (payload: {
        presentationId: string;
        items: PresentationSlotPayload[];
      }) => {
        return presentationsApi.replaceSlots(payload.presentationId, payload.items);
      },
      onSuccess: () => refreshSavedDraft("presentation"),
    },
    "Unable to save presentation slots."
  );

  const createScheduleMutation = useSafeMutation(
    {
      mutationFn: (payload: {
        name: string;
        description?: string;
        timezone?: string;
        start_at: string;
        end_at: string;
        scope_to_presentation_id: string;
      }) =>
        schedulesApi.create(payload),
      onSuccess: () => refreshSavedDraft("schedule"),
    },
    "Unable to create schedule."
  );

  const createScheduleItemsMutation = useSafeMutation(
    {
      mutationFn: async (payload: { scheduleId: string; item: ScheduleItemPayload }) =>
        schedulesApi.createItem(payload.scheduleId, payload.item),
      onSuccess: () => refreshSavedDraft("schedule"),
    },
    "Unable to attach presentation to schedule."
  );

  const createScheduleRequestMutation = useSafeMutation(
    {
      mutationFn: (payload: { schedule_id: string; notes?: string }) =>
        scheduleRequestsApi.create(payload),
    },
    "Unable to submit schedule request."
  );

  const buildSlotSyncKey = (items: SlotMedia[]) => {
    return items
      .slice()
      .sort((a, b) => {
        if (a.slotId !== b.slotId) return a.slotId.localeCompare(b.slotId);
        if (a.order !== b.order) return a.order - b.order;
        return a.mediaId.localeCompare(b.mediaId);
      })
      .map(
        (item) =>
          `${item.clientItemId}|${item.slotId}|${item.mediaId}|${item.order}|${item.durationSeconds}|${item.fitMode}|${item.audioEnabled}|${item.loopEnabled}|${item.pageNumber ?? ""}`
      )
      .join(";");
  };

  const buildScheduleSyncKey = () => {
    const name = wizardState.scheduleName.trim();
    const description = wizardState.scheduleDescription.trim();
    return `${name}|${description}|${wizardState.timezone}|${wizardState.startAt}|${wizardState.endAt}`;
  };

  const buildScheduleItemSyncKey = () => {
    const screenIds = [...wizardState.selectedScreenIds].sort().join(",");
    const groupIds = [...wizardState.selectedGroupIds].sort().join(",");
    return `${wizardState.presentationId}|${wizardState.startAt}|${wizardState.endAt}|${wizardState.priority}|${screenIds}|${groupIds}`;
  };

  function formatScheduleTimestamp(value: string) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toISOString();
  }

  const canProceed = (): boolean => {
    switch (currentStep) {
      case 1:
        return wizardState.selectedLayout !== null;
      case 2:
        return wizardState.slotMedia.length > 0 && wizardState.slotMedia.every((item) => {
          if (item.mediaType !== "DOCUMENT") return true;
          const page = item.pageNumber ?? 1;
          return Number.isSafeInteger(page) && page > 0 && (item.pageCount == null || page <= item.pageCount);
        });
      case 3:
        return (wizardState.selectedScreenIds.length > 0 || wizardState.selectedGroupIds.length > 0) &&
          Boolean(targetValidation?.valid && targetValidation.screenIds === wizardState.selectedScreenIds &&
            targetValidation.groupIds === wizardState.selectedGroupIds && targetValidation.sessionGeneration === sessionGeneration);
      case 4:
        return (
          wizardState.scheduleName.trim() !== "" &&
          wizardState.startAt !== "" &&
          wizardState.endAt !== "" &&
          scheduleTimingValidation.isValid
        );
      case 5:
        return Boolean(
          wizardState.scheduleId &&
          wizardState.selectedLayout &&
          wizardState.slotMedia.length > 0 &&
          (wizardState.selectedScreenIds.length > 0 || wizardState.selectedGroupIds.length > 0) &&
          wizardState.scheduleName.trim() &&
          scheduleTimingValidation.isValid
        );
      default:
        return false;
    }
  };

  const handleNext = async () => {
    const expectedGeneration = apiClient.getSessionGeneration();
    const intent = currentIntent.current;
    const owner = location.key;
    const stillCurrent = () => routeOwner.current.active && routeOwner.current.key === owner &&
      expectedGeneration === apiClient.getSessionGeneration() && currentIntent.current === intent;
    if (currentStep >= STEPS.length) return;

    if (currentStep === 1) {
      if (!wizardState.selectedLayout) return;

      const layoutId = wizardState.selectedLayout.id;
      if (wizardState.presentationId && wizardState.presentationLayoutId === layoutId) {
        setCurrentStep((prev) => prev + 1);
        return;
      }

      try {
        const presentation = await createPresentationMutation.mutateAsync({
          name: wizardState.selectedLayout.name,
          description: wizardState.selectedLayout.description || undefined,
          layout_id: layoutId,
          scope_to_layout: true,
        });
        if (!stillCurrent()) return;
        updateState({
          presentationId: presentation.id,
          presentationLayoutId: layoutId,
        });
        setCurrentStep((prev) => prev + 1);
      } catch {
        return;
      }
      return;
    }

    if (currentStep === 2 || currentStep === 3) {
      if (currentStep === 3 && !canProceed()) return;
      if (!wizardState.selectedLayout) return;
      let presentationId = wizardState.presentationId;
      if (!presentationId || wizardState.presentationLayoutId !== wizardState.selectedLayout.id) {
        try {
          const presentation = await createPresentationMutation.mutateAsync({
            name: wizardState.selectedLayout.name,
            description: wizardState.selectedLayout.description || undefined,
            layout_id: wizardState.selectedLayout.id,
            scope_to_layout: true,
          });
          if (!stillCurrent()) return;
          presentationId = presentation.id;
          updateState({ presentationId, presentationLayoutId: wizardState.selectedLayout.id });
        } catch { return; }
      }
      const syncKey = buildSlotSyncKey(wizardState.slotMedia);
      if (
        wizardState.presentationSlotSyncKey === syncKey &&
        wizardState.presentationSlotSyncPresentationId === presentationId
      ) {
        setCurrentStep((prev) => prev + 1);
        return;
      }

      const payloadItems = buildPresentationSlotPayloads(wizardState.slotMedia);

      try {
        await createPresentationSlotsMutation.mutateAsync({
          presentationId: presentationId,
          items: payloadItems,
        });
        if (!stillCurrent()) return;
        updateState({
          presentationSlotSyncKey: syncKey,
          presentationSlotSyncPresentationId: presentationId,
        });
        setCurrentStep((prev) => prev + 1);
      } catch {
        return;
      }
      return;
    }

    if (currentStep === 4) {
      if (!scheduleTimingValidation.isValid) {
        if (scheduleTimingValidation.errors.length > 0) {
          toast({
            title: "Schedule timing issue",
            description: scheduleTimingValidation.errors[0],
            variant: "destructive",
          });
        }
        return;
      }

      if (!await checkCurrentAvailability(stillCurrent)) return;

      if (!wizardState.presentationId) {
        toast({
          title: "Missing presentation",
          description: "Please go back and select a layout again.",
          variant: "destructive",
        });
        return;
      }

      const scheduleKey = buildScheduleSyncKey();
      let scheduleId = wizardState.scheduleId ?? null;

      if (!scheduleId || wizardState.scheduleSyncKey !== scheduleKey) {
        try {
          const schedule = await createScheduleMutation.mutateAsync({
            name: wizardState.scheduleName.trim(),
            description: wizardState.scheduleDescription.trim() || undefined,
            timezone: wizardState.timezone || undefined,
            start_at: formatScheduleTimestamp(wizardState.startAt),
            end_at: formatScheduleTimestamp(wizardState.endAt),
            scope_to_presentation_id: wizardState.presentationId,
          });
          if (!stillCurrent()) return;
          scheduleId = schedule.id;
          updateState({
            scheduleId,
            scheduleSyncKey: scheduleKey,
            scheduleItemSyncKey: null,
            scheduleItemSyncScheduleId: null,
          });
        } catch {
          return;
        }
      }

      const itemKey = buildScheduleItemSyncKey();
      if (
        wizardState.scheduleItemSyncKey === itemKey &&
        wizardState.scheduleItemSyncScheduleId === scheduleId
      ) {
        setCurrentStep((prev) => prev + 1);
        return;
      }

      const itemPayload: ScheduleItemPayload = {
        presentation_id: wizardState.presentationId,
        start_at: formatScheduleTimestamp(wizardState.startAt),
        end_at: formatScheduleTimestamp(wizardState.endAt),
        priority: wizardState.priority,
        screen_ids: wizardState.selectedScreenIds.length ? wizardState.selectedScreenIds : undefined,
        screen_group_ids: wizardState.selectedGroupIds.length ? wizardState.selectedGroupIds : undefined,
      };

      try {
        await createScheduleItemsMutation.mutateAsync({
          scheduleId: scheduleId!,
          item: itemPayload,
        });
        if (!stillCurrent()) return;
        updateState({
          scheduleItemSyncKey: itemKey,
          scheduleItemSyncScheduleId: scheduleId,
        });
        setCurrentStep((prev) => prev + 1);
      } catch {
        return;
      }
      return;
    }

    setCurrentStep((prev) => prev + 1);
  };

  const handleBack = () => {
    if (currentStep > 1) {
      setCurrentStep((prev) => prev - 1);
    }
  };

  const handleSubmit = async () => {
    const expectedGeneration = apiClient.getSessionGeneration();
    const intent = currentIntent.current;
    const owner = location.key;
    const stillCurrent = () => routeOwner.current.active && routeOwner.current.key === owner &&
      expectedGeneration === apiClient.getSessionGeneration() && currentIntent.current === intent;
    if (!wizardState.scheduleId) {
      toast({
        title: "Missing schedule",
        description: "Please complete the schedule step before submitting.",
        variant: "destructive",
      });
      return;
    }

    setIsSubmitting(true);

    try {
      if (!await checkCurrentAvailability(stillCurrent)) return;
      await createScheduleRequestMutation.mutateAsync({
        schedule_id: wizardState.scheduleId,
        notes: wizardState.approvalNotes.trim() || "Need approval",
      });
      if (expectedGeneration !== apiClient.getSessionGeneration()) return;
      const freshness = await applyMutationEffects(queryClient, { domain: "schedule", expectedGeneration });
      if (!stillCurrent()) return;
      toast({
        title: "Request submitted",
        description: freshness.refreshed ? "Your schedule request has been submitted for approval." : "Request saved. Active data could not refresh; retry loading the queue.",
      });
      navigate("/schedule");
    } catch (error) {
      if (!stillCurrent()) return;
      if (error instanceof ApiError && error.code === "CONFLICT") {
        const details = error.details as
          | { reservation_conflicts?: ReservationConflictItem[] }
          | undefined;
        const firstConflict = details?.reservation_conflicts?.[0];
        if (firstConflict) {
          toast({
            title: "Screen reservation conflict",
            description: formatConflictLabel(firstConflict),
            variant: "destructive",
          });
        }
      }
    } finally {
      if (routeOwner.current.active && expectedGeneration === apiClient.getSessionGeneration()) setIsSubmitting(false);
    }
  };

  const updateState = (updates: Partial<ScheduleWizardState>) => {
    setWizardState((prev) => ({ ...prev, ...updates }));
  };

  async function checkCurrentAvailability(stillCurrent: () => boolean): Promise<boolean> {
    const key = availabilityKey;
    const result = await refetchReservationPreview();
    if (!stillCurrent() || currentAvailabilityKey.current !== key) return false;
    const fresh = currentScheduleAvailability(result.data, key, performance.now());
    if (result.isError || !fresh) {
      toast({ title: "Availability not verified", description: "Your draft is preserved. The check will retry automatically; no request was submitted.", variant: "destructive" });
      return false;
    }
    if (Date.parse(reservationPayload.start_at) <= fresh.serverNowMs || Date.parse(reservationPayload.end_at) <= Date.parse(reservationPayload.start_at)) {
      toast({ title: "Choose a future window", description: "This window has elapsed or is invalid. Update the timing before continuing.", variant: "destructive" });
      return false;
    }
    if (fresh.reservation_conflicts.length) {
      toast({ title: "Screen reservation conflict", description: formatConflictLabel(fresh.reservation_conflicts[0]!), variant: "destructive" });
      return false;
    }
    if (!fresh.resolved_screen_ids.length) {
      toast({ title: "No usable screens", description: "Select a screen or a non-empty group before continuing.", variant: "destructive" });
      return false;
    }
    return true;
  }

  useEffect(() => {
    if (hasRestored || reuseId || !currentUserId) return;
    const state = location.state as ScheduleCreatorLocationState | null;
    if (state?.restoreDraft) {
      const stored = typeof window === "undefined" ? null : sessionStorage.getItem(draftStorageKey);
      if (stored) {
        try {
          const parsed = JSON.parse(stored) as { state: ScheduleWizardState; step?: number };
          if (parsed?.state) {
            setWizardState({
              ...initialState,
              ...parsed.state,
              slotMedia: normalizeRestoredSlotMedia(parsed.state.slotMedia),
            });
            setCurrentStep(state.step ?? parsed.step ?? 1);
          } else if (state.step) {
            setCurrentStep(state.step);
          }
        } catch {
          if (state.step) {
            setCurrentStep(state.step);
          }
        }
      } else if (state.step) {
        setCurrentStep(state.step);
      }
    }
    setHasRestored(true);
  }, [hasRestored, location.state, reuseId, currentUserId, draftStorageKey]);

  useEffect(() => {
    if (!hasRestored || !currentUserId || typeof window === "undefined") return;
    const payload = JSON.stringify({ state: wizardState, step: currentStep });
    sessionStorage.setItem(draftStorageKey, payload);
  }, [wizardState, currentStep, hasRestored, currentUserId, draftStorageKey]);

  if (authorization.isLoading) return <p role="status" className="py-10 text-sm text-muted-foreground">Checking schedule access…</p>;
  if (!canCreateScheduleFlow(authorization.can)) return (
    <div className="space-y-3 py-10">
      <h1 className="text-xl font-semibold">Schedule creation unavailable</h1>
      <p className="text-sm text-muted-foreground">Your current permissions do not cover every step needed to create and submit a schedule.</p>
      <Button variant="outline" onClick={() => navigate("/schedule")}>Back to Schedule Queue</Button>
    </div>
  );
  if (reuseId && (reuseQuery.isError || seededReuse.current !== reuseKey)) return (
    <section className="space-y-3 py-10" aria-label="Reuse schedule">
      <h1 className="text-xl font-semibold">Reschedule</h1>
      {reuseQuery.isError ? <p role="alert">{reuseQuery.error instanceof Error ? reuseQuery.error.message : "The source schedule could not be loaded."} The original schedule has not been changed.</p>
        : <p role="status">Loading current layout, media and audience…</p>}
      {reuseQuery.isError && <Button variant="outline" onClick={() => void reuseQuery.refetch()}>Retry reading schedule</Button>}
      <Button variant="outline" onClick={() => navigate("/schedule")}>Back to Schedule Queue</Button>
    </section>
  );

  return (
    <div className="space-y-5 pb-4">
      <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-foreground">Create Schedule</h1>
          <p className="mt-1 text-sm text-muted-foreground">Choose content, audience, and timing before submitting.</p>
          {reuseId && <p role="status" className="mt-2 text-sm text-muted-foreground">The screens from your previous schedule are already selected. Keep them or choose different screens, then continue to set a new time. Your layout, media and schedule details have been copied; the original schedule stays unchanged.</p>}
        </div>
        <Button size="sm" variant="ghost" className="shrink-0" onClick={() => navigate("/schedule")}>
          Cancel
        </Button>
      </div>

      <ol aria-label="Schedule steps" className="grid grid-cols-5 gap-1 border-b border-border">
          {STEPS.map((step) => {
            const isActive = currentStep === step.id;
            const isCompleted = currentStep > step.id;
            return (
              <li
                key={step.id}
                aria-current={isActive ? "step" : undefined}
                className={`flex min-w-0 flex-col items-center gap-1 border-b-2 px-1 pb-3 text-center text-xs sm:flex-row sm:justify-center sm:text-sm ${
                  isActive ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground"
                }`}
              >
                <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${isCompleted ? "border-primary text-primary" : isActive ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}>
                  {isCompleted ? <Check className="h-3.5 w-3.5" /> : step.id}
                </span>
                <span className="truncate">{step.label}</span>
              </li>
            );
          })}
      </ol>

      <section aria-label={`${STEPS[currentStep - 1]?.label ?? "Schedule"} step`} className="min-h-[40vh]">
        {currentStep === 1 && (
          <StepLayoutSelect
            selectedLayout={wizardState.selectedLayout}
            onSelectLayout={(layout) => {
              updateState({
                selectedLayout: layout,
                slotMedia: [],
                presentationId: null,
                presentationLayoutId: null,
                presentationSlotSyncKey: null,
                presentationSlotSyncPresentationId: null,
                scheduleId: null,
                scheduleSyncKey: null,
                scheduleItemSyncKey: null,
                scheduleItemSyncScheduleId: null,
              });
            }}
          />
        )}
        {currentStep === 2 && wizardState.selectedLayout && (
          <StepMediaAssign
            layout={wizardState.selectedLayout}
            slotMedia={wizardState.slotMedia}
            onUpdateSlotMedia={(slotMedia) =>
              updateState({
                slotMedia,
                presentationSlotSyncKey: null,
                presentationSlotSyncPresentationId: null,
              })
            }
          />
        )}
        {currentStep === 3 && (
          <StepScreenSelect
            selectedScreenIds={wizardState.selectedScreenIds}
            selectedGroupIds={wizardState.selectedGroupIds}
            onValidationChange={setTargetValidation}
            onUpdateSelection={(screenIds, groupIds) =>
              updateState({
                selectedScreenIds: screenIds,
                selectedGroupIds: groupIds,
                scheduleItemSyncKey: null,
                scheduleItemSyncScheduleId: null,
              })
            }
          />
        )}
        {currentStep === 4 && (
          <div className="space-y-6">
          {reuseId && <section aria-label="Copied layout and media" className="rounded-lg border p-4 space-y-3">
            <div className="flex items-center justify-between gap-3"><h2 className="font-semibold">Layout and media from your previous schedule</h2>
              <Button variant="outline" onClick={() => setCurrentStep(2)}>Change layout or media</Button></div>
            <p className="text-sm text-muted-foreground">{wizardState.selectedLayout?.name}. Review your copied content below, or go back to make changes.</p>
            <div className="max-w-2xl"><LayoutPreview state={wizardState} /></div>
          </section>}
          <StepScheduleDetails
            scheduleName={wizardState.scheduleName}
            scheduleDescription={wizardState.scheduleDescription}
            timezone={wizardState.timezone}
            startAt={wizardState.startAt}
            endAt={wizardState.endAt}
            priority={wizardState.priority}
            validationErrors={scheduleTimingValidation.errors}
            isCheckingAvailability={scheduleTimingValidation.isChecking}
            hasSelectedTargets={wizardState.selectedScreenIds.length > 0 || wizardState.selectedGroupIds.length > 0}
            onApplyQuickPreset={applyQuickPreset}
            activeQuickPreset={appliedQuickPreset?.startAt === wizardState.startAt && appliedQuickPreset.endAt === wizardState.endAt ? appliedQuickPreset.id : undefined}
            onUpdate={(details) =>
              updateState({
                ...details,
                scheduleId: null,
                scheduleSyncKey: null,
                scheduleItemSyncKey: null,
                scheduleItemSyncScheduleId: null,
              })
            }
          />
          </div>
        )}
        {currentStep === 5 && (
          <StepReview
            state={wizardState}
            approvalNotes={wizardState.approvalNotes}
            onUpdateNotes={(approvalNotes) => updateState({ approvalNotes })}
            validationErrors={scheduleTimingValidation.errors}
            isCheckingAvailability={scheduleTimingValidation.isChecking}
            availabilityCheckedAt={scheduleTimingValidation.checkedAt}
            availabilityError={reservationPreviewQuery.isError ? "Availability could not be checked. Your draft is preserved; checks retry automatically." : undefined}
            onRecheckAvailability={() => {
              const intent = currentIntent.current;
              const generation = apiClient.getSessionGeneration();
              void checkCurrentAvailability(() => currentIntent.current === intent && routeOwner.current.active && generation === apiClient.getSessionGeneration());
            }}
          />
        )}
      </section>

      <div className="sticky bottom-0 z-10 flex items-center justify-between gap-3 border-t border-border bg-background py-3">
        <Button variant="outline" onClick={handleBack} disabled={currentStep === 1}>
          <ChevronLeft className="h-4 w-4 mr-2" />
          Back
        </Button>

        {currentStep < STEPS.length ? (
          <Button
            onClick={handleNext}
            disabled={
              !canProceed() ||
              (currentStep === 1 && createPresentationMutation.isPending) ||
              ((currentStep === 2 || currentStep === 3) && (createPresentationMutation.isPending || createPresentationSlotsMutation.isPending)) ||
              (currentStep === 4 &&
                (createScheduleMutation.isPending || createScheduleItemsMutation.isPending))
            }
          >
            Continue
            <ChevronRight className="h-4 w-4 ml-2" />
          </Button>
        ) : (
          <Button onClick={handleSubmit} disabled={isSubmitting || !canProceed()}>
            {isSubmitting ? "Submitting..." : "Submit for Approval"}
            <Send className="h-4 w-4 ml-2" />
          </Button>
        )}
      </div>
    </div>
  );
}
