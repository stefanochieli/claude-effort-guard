export type Reason =
  | 'bash_error'
  | 'test_failure_pattern'
  | 'repeated_error'
  | 'persistent_failure'
  | 'read_loop'
  | 'edit_error'

export type Metrics = {
  contextPercent: number | null
  /** Last context percentage that could be read; keeps the context toast armed state across a failed reading. */
  lastKnownContextPercent: number | null
  /** input + output + cache creation tokens of the last turn: the fresh work, without the cache re-reads. */
  lastTurnTokens: number | null
  /** Cache-read tokens of the last turn, summed over every model call of the turn: large after a long tool loop. */
  lastTurnCachedTokens?: number | null
  consecutiveStruggles: number
  /** Redacted (no tokens, passwords or URL credentials) and shortened copy of the command. */
  lastStruggleCommand: string | null
  /** Hash of the whole command, to tell the same failure across turns. */
  lastStruggleKey?: string | null
  lastStruggleReason?: Reason | null
  /** Session cost so far in USD, as /cost totals it; null where the host keeps no cost ledger. */
  costUsd?: number | null
  /** Highest percentUsed among the rate-limit windows of the last API response. */
  rateLimitPercent?: number | null
  lastKnownRateLimitPercent?: number | null
  /** A narrower command that reruns only the failing tests, redacted. */
  rerunHint?: string | null
  /** Paths of the last files edited successfully, newest first. */
  touchedFiles?: string[]
}

export type Turn = {
  struggled: boolean
  reason: Reason | null
  command: string | null
  /** Reads per file path (and per offset/limit range) in this turn, reset by a successful edit of the file. */
  reads?: Record<string, number>
  rerun?: string | null
  /** Hash of the last failing command. */
  key?: string | null
  /** Hashes of the commands still failing in this turn; a later success removes one. */
  pending?: string[]
  /** Cause that no passing command undoes (failed edit, read loop). */
  other?: Reason | null
  /** modelHints: the rerun line was already given to the model in this turn. */
  rerunHinted?: boolean
  /** modelHints: the streak line was already given to the model in this turn. */
  seriesHinted?: boolean
}

export type LogEntry = {
  ts: string
  /** First 8 characters of the id the plugin generated for the session that wrote the entry. */
  session?: string
  /** Repository name, or the working directory's name; absent in entries of older versions. */
  project?: string | null
  contextPercent: number | null
  lastTurnTokens: number | null
  costUsd?: number | null
  struggled: boolean
  reason: Reason | null
  consecutiveStruggles: number
  /** Why the turn ended when it was not an answer; such a turn leaves the streak as it was. */
  ended?: 'aborted' | 'error' | 'refusal'
}

declare module 'claude-code' {
  interface PluginState {
    'effort-guard': { metrics: Metrics; turn: Turn; recent: LogEntry[] }
  }
}
