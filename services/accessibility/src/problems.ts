// Problem types (RFC 9457 `type`) this service answers with; listed in
// contracts/openapi/accessibility.yaml. One spelling, used by throwers and by the error-code mapping.
export const PROBLEM = {
  unknownCity: '/problems/unknown-city',
  noTimetable: '/problems/no-timetable',
  carRoutingUnavailable: '/problems/car-routing-unavailable',
  calculationsBusy: '/problems/calculations-busy',
  calculationNotDone: '/problems/calculation-not-done',
  dateOutsideFeed: '/problems/date-outside-feed',
  originOutsideCity: '/problems/origin-outside-city',
} as const;
