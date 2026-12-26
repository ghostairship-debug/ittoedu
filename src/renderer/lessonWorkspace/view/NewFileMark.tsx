/** Small paper previews for the blank-file chooser. The compact menu uses its line icons. */
export function NewFileMark({ format }: { format: 'glx' | 'pptx' | 'docx' | 'xlsx' | 'html' }) {
  return <svg className="workspace-file-mark" data-format={format} width="44" height="46" viewBox="0 0 44 46"
    fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 7h17l8 9v24q0 3-3 3H10q-3 0-3-3V10q0-3 3-3Z" fill="currentColor" stroke="none" opacity=".12" />
    <path d="M13 3.5h16l8 8v26q0 3-3 3H13q-3 0-3-3v-31q0-3 3-3Z" fill="var(--panel-bg-elevated)" />
    <path d="M10.5 12h26v25q0 3-3 3h-20q-3 0-3-3Z" fill="currentColor" stroke="none" opacity=".06" />
    <path d="M28 4v6q0 3 3 3h5.5" fill="currentColor" fillOpacity=".22" />
    {format === 'glx' && <>
      <path d="m15 22 8.5-4.5L32 22l-8.5 4.5Z" fill="currentColor" />
      <path d="m15 26 8.5 4.5L32 26m-17 4.5 8.5 4.5 8.5-4.5" />
    </>}
    {format === 'pptx' && <>
      <path d="M23 19a7.5 7.5 0 1 0 7.5 7.5H23Z" fill="currentColor" fillOpacity=".16" />
      <path d="M26 17.5V23h5.5a6 6 0 0 0-5.5-5.5Z" fill="currentColor" />
    </>}
    {format === 'docx' && <>
      <path d="M16 19h8" strokeWidth="3" />
      <path d="M16 24h15m-15 4.5h15M16 33h11" />
    </>}
    {format === 'xlsx' && <>
      <rect x="15.5" y="19" width="16" height="14" rx="1" />
      <path d="M16 23.5h15M16 28.5h15M21 23.5v9" />
      <path d="M16 19h15v4H16z" fill="currentColor" opacity=".5" />
    </>}
    {format === 'html' && <path d="m18.5 22-4 4 4 4m10-8 4 4-4 4M25 19l-3 14" strokeWidth="2.2" />}
  </svg>
}
