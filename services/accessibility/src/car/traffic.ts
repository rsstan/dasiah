// Traffic on the roads by hour of the departure (docs/05-algorithms.md#7). OSRM answers
// free-flow driving times; at rush hour the same trip takes much longer. A profile is a list of
// hour periods with a factor, covering the whole day without gaps:
//   "0-6:1.0,6-7:1.3,7-10:1.7,10-15:1.5,15-19:1.8,19-22:1.3,22-24:1.0"
// The default is derived from the TomTom Traffic Index of Warsaw for 2025 (congestion level =
// extra travel time over free flow: 72.3 % in the morning rush hour, 51.3 % on average over the
// whole week including nights); see the method description for the derivation.

export interface TrafficPeriod {
  /** First hour of the period (inclusive), 0-23. */
  readonly fromHour: number;
  /** End hour (exclusive), 1-24. */
  readonly toHour: number;
  /** Multiplier of the free-flow car time, 1 = no congestion. */
  readonly factor: number;
}

export const DEFAULT_CAR_TRAFFIC = '0-6:1.0,6-7:1.3,7-10:1.7,10-15:1.5,15-19:1.8,19-22:1.3,22-24:1.0';

const PERIOD = /^(\d{1,2})-(\d{1,2}):(\d+(?:\.\d+)?)$/;

/** Parses a profile; throws when a period is malformed or the periods do not cover 0-24 in order. */
export function parseTrafficProfile(text: string): TrafficPeriod[] {
  const periods = text.split(',').map((part) => {
    const match = PERIOD.exec(part.trim());
    if (match === null) {
      throw new Error(`"${part.trim()}" is not "<from>-<to>:<factor>"`);
    }
    const [, from, to, factor] = match;
    return { fromHour: Number(from), toHour: Number(to), factor: Number(factor) };
  });
  let hour = 0;
  for (const period of periods) {
    if (period.fromHour !== hour || period.toHour <= period.fromHour || period.toHour > 24) {
      throw new Error(`periods must follow each other from 0 to 24; "${period.fromHour}-${period.toHour}" does not`);
    }
    if (period.factor < 1 || period.factor > 5) {
      throw new Error(`a factor must be between 1 and 5, not ${period.factor}`);
    }
    hour = period.toHour;
  }
  if (hour !== 24) {
    throw new Error('the periods must end at 24');
  }
  return periods;
}

/** The factor at a departure in seconds from the start of the service day (may exceed 24 h). */
export function trafficFactor(profile: readonly TrafficPeriod[], departureS: number): number {
  const hour = Math.floor((((departureS % 86_400) + 86_400) % 86_400) / 3600);
  return profile.find((p) => hour >= p.fromHour && hour < p.toHour)?.factor ?? 1;
}
