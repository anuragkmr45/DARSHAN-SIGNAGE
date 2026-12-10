import { Calendar as CalendarIcon, Clock } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card } from "@/components/ui/card";
import { formatLocalDateTime, minimumScheduleStart, type ScheduleQuickPresetId } from "@/lib/scheduleQuickPresets";
import { browserScheduleTimeZone, normalizeScheduleTimeZone } from "@/lib/scheduleTimeZone";

interface StepScheduleDetailsProps {
  fixedInputTimezone?: string;
  scheduleName: string;
  scheduleDescription: string;
  timezone: string;
  startAt: string;
  endAt: string;
  priority: number;
  validationErrors?: string[];
  isCheckingAvailability?: boolean;
  hasSelectedTargets?: boolean;
  onApplyQuickPreset?: (preset: ScheduleQuickPresetId) => void;
  activeQuickPreset?: ScheduleQuickPresetId;
  onUpdate: (updates: Partial<{
    scheduleName: string;
    scheduleDescription: string;
    timezone: string;
    startAt: string;
    endAt: string;
    priority: number;
  }>) => void;
}

const priorityOptions = [
  { value: "0", label: "Normal", description: "Standard priority" },
  { value: "1", label: "High", description: "Takes precedence over normal" },
  { value: "2", label: "Urgent", description: "Highest priority level" },
];

function scheduleDurationLabel(startAt: string, endAt: string): string {
  const elapsedMs = new Date(endAt).getTime() - new Date(startAt).getTime();
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return "Invalid range";
  if (elapsedMs > 0 && elapsedMs < 60_000) return "Less than a minute";

  let minutes = Math.floor(elapsedMs / 60_000);
  const days = Math.floor(minutes / (24 * 60));
  minutes %= 24 * 60;
  const hours = Math.floor(minutes / 60);
  minutes %= 60;
  const parts = [
    days && `${days} ${days === 1 ? "day" : "days"}`,
    hours && `${hours} ${hours === 1 ? "hour" : "hours"}`,
    minutes && `${minutes} ${minutes === 1 ? "minute" : "minutes"}`,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "0 minutes";
}

export function StepScheduleDetails({
  fixedInputTimezone,
  scheduleName,
  scheduleDescription,
  timezone,
  startAt,
  endAt,
  priority,
  validationErrors,
  isCheckingAvailability,
  hasSelectedTargets,
  onApplyQuickPreset,
  activeQuickPreset,
  onUpdate,
}: StepScheduleDetailsProps) {
  const currentTimezone = normalizeScheduleTimeZone(timezone || browserScheduleTimeZone());
  const timezoneOptions = Array.from(
    new Set([
      currentTimezone,
      "UTC",
      "Asia/Kolkata",
      "Asia/Dubai",
      "Europe/London",
      "Europe/Berlin",
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "Australia/Sydney",
    ]),
  );

  const quickPresets: Array<{ id: ScheduleQuickPresetId; label: string }> = [
    { id: "today", label: "Today" },
    { id: "tomorrow", label: "Tomorrow" },
    { id: "this_week", label: "Rest of This Week" },
    { id: "this_month", label: "Rest of This Month" },
  ];

  const minDate = minimumScheduleStart();
  const minLocalValue = minDate ? formatLocalDateTime(minDate) : undefined;
  const minStartAt = minDate && minLocalValue && new Date(minLocalValue).getTime() === minDate.getTime()
    ? minLocalValue
    : undefined;
  const minEndAt = startAt || minStartAt;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Schedule Details</h2>
        <p className="text-sm text-muted-foreground">
          Set the name, timing, and priority for your schedule
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left column - Basic info */}
        <div className="space-y-6">
          <Card className="p-4 space-y-4">
            <h3 className="font-medium flex items-center gap-2">
              <Clock className="h-4 w-4 text-primary" />
              Basic Information
            </h3>

            <div className="space-y-2">
              <Label htmlFor="schedule-name">Schedule Name *</Label>
              <Input
                id="schedule-name"
                value={scheduleName}
                onChange={(e) => onUpdate({ scheduleName: e.target.value })}
                placeholder="e.g., Q1 Marketing Campaign"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="schedule-desc">Description</Label>
              <Textarea
                id="schedule-desc"
                value={scheduleDescription}
                onChange={(e) => onUpdate({ scheduleDescription: e.target.value })}
                placeholder="Describe what this schedule is for..."
                rows={3}
              />
            </div>

            <div className="space-y-2">
              <Label>Priority</Label>
              <Select
                value={priority.toString()}
                onValueChange={(val) => onUpdate({ priority: parseInt(val) })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select priority" />
                </SelectTrigger>
                <SelectContent>
                  {priorityOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      <div className="flex flex-col">
                        <span>{opt.label}</span>
                        <span className="text-xs text-muted-foreground">
                          {opt.description}
                        </span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>Audit Timezone</Label>
              <Select value={fixedInputTimezone || timezone} disabled={Boolean(fixedInputTimezone)} onValueChange={(value) => onUpdate({ timezone: value })}>
                <SelectTrigger aria-label="Schedule timezone">
                  <SelectValue placeholder="Select timezone" />
                </SelectTrigger>
                <SelectContent className="max-h-80">
                  {timezoneOptions.map((option) => (
                    <SelectItem key={option} value={option}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {fixedInputTimezone ? `Enter dates in ${fixedInputTimezone}, the current browser timezone. Times are stored as UTC instants.` : "Stored for audit and operator visibility. Playback still executes against UTC timestamps."}
              </p>
            </div>
          </Card>
        </div>

        {/* Right column - Date/Time */}
        <div className="space-y-6">
          <Card className="p-4 space-y-4">
            <h3 className="font-medium flex items-center gap-2">
              <CalendarIcon className="h-4 w-4 text-primary" />
              Schedule Timing
            </h3>

            <div className="space-y-2">
              <Label htmlFor="start-at">Start Date &amp; Time *{fixedInputTimezone ? ` (${fixedInputTimezone})` : ""}</Label>
              <Input
                id="start-at"
                type="datetime-local"
                value={startAt}
                onChange={(e) => onUpdate({ startAt: e.target.value })}
                min={minStartAt}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="end-at">End Date &amp; Time *{fixedInputTimezone ? ` (${fixedInputTimezone})` : ""}</Label>
              <Input
                id="end-at"
                type="datetime-local"
                value={endAt}
                onChange={(e) => onUpdate({ endAt: e.target.value })}
                min={minEndAt}
              />
            </div>

            {isCheckingAvailability && (
              <div className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                Checking selected screens and groups for schedule conflicts...
              </div>
            )}

            {validationErrors && validationErrors.length > 0 && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                <p className="font-medium">Schedule timing needs attention</p>
                <ul className="mt-2 list-disc pl-5 space-y-1">
                  {validationErrors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              </div>
            )}

            {startAt && endAt && (
              <div className="p-3 bg-muted/50 rounded-lg">
                <p className="text-sm font-medium">Duration</p>
                <p className="text-sm text-muted-foreground" aria-live="polite">{scheduleDurationLabel(startAt, endAt)}</p>
              </div>
            )}
          </Card>

          {/* Quick presets */}
          {onApplyQuickPreset && <Card className="p-4 space-y-3">
            <h3 className="font-medium text-sm">Quick Presets</h3>
            <p className="text-xs text-muted-foreground">
              Today and the remaining week/month start at least two minutes from now.
              Tomorrow covers the whole next day. Ranges end at midnight, next Monday,
              or the first of next month. Review conflicts before continuing.
            </p>
            <div className="flex flex-wrap gap-2">
              {quickPresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={activeQuickPreset === preset.id}
                  onClick={() => onApplyQuickPreset?.(preset.id)}
                  disabled={!hasSelectedTargets || isCheckingAvailability}
                  className={`px-3 py-1 text-sm border rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${activeQuickPreset === preset.id ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            {!hasSelectedTargets && (
              <p className="text-xs text-muted-foreground">
                Select at least one screen or group to use quick presets.
              </p>
            )}
          </Card>}
        </div>
      </div>
    </div>
  );
}
