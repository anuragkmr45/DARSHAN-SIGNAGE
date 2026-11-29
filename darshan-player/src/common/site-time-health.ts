export interface SiteTimeConfig {
  schema_version: 1
  revision: string
  site_id: string
  expected_source: string
  health_file: string
  max_offset_ms: number
  max_error_bound_ms: number
  max_sample_age_ms: number
}
export interface SiteTimeSnapshot {
  schema_version: 1
  config_revision: string
  expected_source: string
  actual_source: string | null
  offset_ms: number | null
  error_bound_ms: number | null
  sampled_at_utc: string
  host_boot_id: string
  sampled_uptime_ms: number
  status: 'healthy' | 'waiting' | 'unavailable'
  reason: string
  utc_accuracy: 'site-relative' | 'verified' | 'unknown'
}
export interface SiteTimeHealth {
  required: boolean
  status: 'healthy' | 'waiting' | 'unavailable'
  reason: string
  expected_source: string | null
  actual_source: string | null
  offset_ms: number | null
  error_bound_ms: number | null
  sample_age_ms: number | null
  utc_accuracy: 'site-relative' | 'verified' | 'unknown'
  config_revision?: string
  site_id?: string
}
