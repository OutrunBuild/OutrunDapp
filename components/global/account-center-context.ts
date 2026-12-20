'use client'

import { createContext } from 'react'

import type { AccountCenter } from './use-account-center'

/** The single AccountCenter context object (provider + consumer import this module directly so
 *  tests that mock the hook module do not have to re-export the context). */
export const AccountCenterContext = createContext<AccountCenter | null>(null)
