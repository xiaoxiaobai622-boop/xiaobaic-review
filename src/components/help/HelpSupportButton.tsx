'use client'

import { LifeBuoy } from 'lucide-react'
import styles from './help.module.css'

export default function HelpSupportButton({ label }: { label: string }) {
  return <button type="button" className={styles.supportButton} onClick={() => window.dispatchEvent(new Event('vidx-open-support'))}>
    <LifeBuoy size={17} aria-hidden="true" /> {label}
  </button>
}
