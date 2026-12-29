/** The code a television shows (six characters: services/tv/login.ts on the server). */
export const CODE_LENGTH = 6

/** What was typed, pasted or scanned: capitals and digits only, « 47k-29p » → « 47K29P ». */
export const cleanCode = (typed: string): string => typed.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH)

/** As the television shows it: « 47K-29P » */
export const showCode = (code: string): string => `${code.slice(0, 3)}-${code.slice(3)}`
