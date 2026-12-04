// The cities this instance serves: every enabled city of transit-data (an admin may add one at
// any time), optionally limited by the CITIES setting. Refreshed at start-up and with every retry
// round of the timetable loader; an activation event of a new city is accepted right away.
import type { TransitClient } from './transit-client.ts';

export class CityDirectory {
  private readonly transit: TransitClient;
  private readonly only: readonly string[];
  private listed: readonly string[] | undefined;

  constructor(transit: TransitClient, only: readonly string[]) {
    this.transit = transit;
    this.only = only;
  }

  /** Whether this instance serves the city (the CITIES setting; empty = all). */
  accepts(code: string): boolean {
    return this.only.length === 0 || this.only.includes(code);
  }

  /** Asks transit-data again; returns the served cities. */
  async refresh(): Promise<readonly string[]> {
    const codes = (await this.transit.cityCodes()).filter((c) => this.accepts(c));
    this.listed = codes;
    return codes;
  }

  /** Last known list, or undefined when transit-data has not answered yet. */
  known(): readonly string[] | undefined {
    return this.listed;
  }

  /** true/false once the list is known, undefined before. */
  isListed(code: string): boolean | undefined {
    return this.listed === undefined ? undefined : this.listed.includes(code);
  }
}
