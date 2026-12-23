import winston from 'winston'
import path from 'path'
import fs from 'fs'

const logDir = path.dirname(process.env.LOG_FILE || 'logs/nexus.log')
if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true })

const { combine, timestamp, printf, colorize, errors } = winston.format

/** Tokens carried by the media addresses (<img> and <video> send no header) never reach the logs, be it
 *  in the access log or in what ffmpeg says of the address it read. */
export const withoutTokens = (text: string) => text.replace(/([?&]token=)[^&\s"'<>]*/gi, '$1[REDACTED]')

/** One entry of the log: the message (or an error's stack), then the error given with it (`{ err }`). */
export function logLine({ level, message, timestamp, stack, err }: { level: string; message?: unknown; timestamp?: unknown; stack?: unknown; err?: unknown }): string {
  const cause = err instanceof Error ? err.stack ?? err.message : err
  return withoutTokens(`${String(timestamp)} [${level}]: ${String(stack || message)}${cause === undefined ? '' : ` — ${String(cause)}`}`)
}
const logFormat = printf(logLine)

export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: combine(
    timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    errors({ stack: true }),
    logFormat,
  ),
  transports: [
    // Colours in a terminal only: pm2's log files (backend-out.log) stay plain text
    new winston.transports.Console({
      format: process.stdout.isTTY
        ? combine(colorize(), timestamp({ format: 'HH:mm:ss' }), logFormat)
        : combine(timestamp({ format: 'HH:mm:ss' }), logFormat),
    }),
    new winston.transports.File({
      filename: process.env.LOG_FILE || 'logs/nexus.log',
      maxsize: 10 * 1024 * 1024, // 10MB
      maxFiles: 5,
      tailable: true,
    }),
  ],
  silent: process.env.NODE_ENV === 'test',
})
