// Chromium suppresses even the local submit event without allow-forms.
// Keep native validation and submit handlers while forbidding form navigation.
export const localFormPolicy = "form-action 'none'"
export const localFormMeta = `<meta http-equiv="Content-Security-Policy" content="${localFormPolicy}">`
export const previewSandbox = 'allow-scripts allow-same-origin allow-forms'
