// Agent-written pages may execute their own scripts, but never with the app's origin or navigation
// powers. Keep this policy in one place: adding allow-same-origin would turn the preview into app code.
export const SITE_SANDBOX = "allow-scripts allow-forms";
