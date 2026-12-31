import { BRAND } from '@/lib/marketing/brand'

// Geometry from h-logo-transparent.svg. Only the lettering follows the studio theme.
export default function BrandWordmark({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 393 120" width="393" height="120" role="img" aria-label={BRAND.zh} className={className}>
      <g transform="translate(-0.6 2.7) scale(0.6)">
        <path d="M52 144L78 84" stroke="#16CFC0" strokeWidth="22" strokeLinecap="round" fill="none"/>
        <path d="M86 148L128 52" stroke="#1F9BFF" strokeWidth="22" strokeLinecap="round" fill="none"/>
        <path d="M128 144L150 94" stroke="#2342D9" strokeWidth="22" strokeLinecap="round" fill="none"/>
        <path d="M166 32 Q169.6 48.4 186 52 Q169.6 55.6 166 72 Q162.4 55.6 146 52 Q162.4 48.4 166 32 Z" fill="#2342D9"/>
      </g>
      <g fill="currentColor">
        <path transform="translate(133.00 81) scale(0.05600 -0.05600)" d="M38 455V324H964V455Z"/>
        <path transform="translate(193.00 81) scale(0.05600 -0.05600)" d="M703 44C774 6 867 -51 912 -90L976 -5C929 33 833 86 764 119ZM640 448V258C640 168 608 65 379 6C403 -18 434 -61 448 -88C692 -8 752 125 752 257V448ZM474 602V121H577V499H811V125H918V602H747V668H956V776H747V847H631V602ZM65 665V118H152V560H197V-90H296V560H343V240C343 232 341 230 335 230C328 230 315 230 298 230C312 202 324 156 326 126C361 126 384 129 405 148C427 166 431 199 431 236V665H296V849H197V665Z"/>
        <path transform="translate(253.00 81) scale(0.05600 -0.05600)" d="M38 455V324H964V455Z"/>
        <path transform="translate(313.00 81) scale(0.05600 -0.05600)" d="M63 790V678H940V790ZM261 597V141H738V597ZM359 324H445V239H359ZM548 324H635V239H548ZM359 500H445V415H359ZM548 500H635V415H548ZM75 531V-42H805V-87H926V535H805V70H198V531Z"/>
      </g>
    </svg>
  )
}
