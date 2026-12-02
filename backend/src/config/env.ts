import { config } from 'dotenv'

// The settings of backend/.env (the working folder's .env, as « dotenv/config » did), read first and
// silently: dotenv ≥ 17 otherwise writes a line to the logs each time it reads the file
config({ quiet: true })
