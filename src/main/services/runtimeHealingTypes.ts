/** Shape of the JSON payload emitted by pwRuntimeHealer.cjs after `@@PACC_RUNTIME_HEAL@@`. */
export interface RawHealEvent {
  v?: number;
  execution_id?: string;
  heal_type?: 'locator' | 'timeout';
  original_locator?: string | null;
  healed_locator?: string | null;
  strategy?: string;
  confidence?: number;
  outcome?: 'healed_passed' | 'heal_failed';
  detail?: string | null;
  spec_file?: string | null;
  line_number?: number | null;
  test_title?: string | null;
  timestamp?: string;
}
