// Some interface texts differ between the DEVELOPMENT SIMULATION (Mock mode) and the real service (HTTP mode): a screen must never
// describe a real operation as simulated, and must never describe a simulation as real. The shared key carries the accurate wording
// for the real service; the simulation wording lives under the same key with the suffix `Mock` (e.g. `backups.notice.created` and
// `backups.notice.createdMock`). `isMock` must be exactly `true` for the simulation wording: a service that does not say so is treated
// as real, because claiming "nothing will really happen" about a real operation is the dangerous mistake.
export const mockKey = (key, isMock) => (isMock === true ? `${key}Mock` : key)
