export type ToScreenshot = { type: 'capture'; request: 'take'; clientId?: string; payload?: never }
export type FromScreenshot = { type: 'capture_status'; request: 'update'; clientId?: string; payload: { busy: boolean; message: string } }
