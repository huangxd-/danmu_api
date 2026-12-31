import { createClient as createFullClient, supportsWasmGc } from '@ani-uni/dan-any';

export { create, toBinary, fromBinary } from '@ani-uni/dan-any';

export async function createClient() {
  const file = supportsWasmGc() ? 'dan-any-full.gc.wasm' : 'dan-any-full.wasm';
  const response = await fetch(new URL(file, import.meta.url));
  if (!response.ok) throw new Error('dan-any WASM HTTP ' + response.status);
  return createFullClient({ wasm: response });
}
export {
  HeatmapConfigSchema,
  HeatmapReportSchema,
  FieldStatsConfigSchema,
  FieldStatsReportSchema,
  ContentStatsConfigSchema,
  ContentStatsReportSchema,
  DailyHeatmapConfigSchema,
  DailyHeatmapReportSchema,
} from '@ani-uni/dan-any/gen/dan_any/v3/analytics_pb.js';
