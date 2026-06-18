/**
 * Vitest global setup for the Alkaline test suite.
 *
 * Runs once before the whole suite. It pins the process time zone to UTC so any incidental date
 * rendering is stable across machines. The runtime itself takes its clock by injection and never
 * reads the ambient time zone, so this only guards test-side incidentals.
 *
 * @packageDocumentation
 */

export default function setup(): void {
  process.env.TZ = 'UTC';
}
