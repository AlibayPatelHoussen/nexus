import type { Request as ExpressRequest } from 'express'
import type { ParamsFlatDictionary } from 'express-serve-static-core'

/**
 * A request whose route parameters are strings. Express 5 types each one as `string | string[]`
 * (a `*splat` parameter is a list); Nexus's routes only have named `:parameters`, always one string.
 */
export type Request = ExpressRequest<ParamsFlatDictionary>
