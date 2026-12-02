export interface AppSettings {
    startWithWindows: boolean;
    startMinimized: boolean;
    rpcEnabled: boolean;
    autoStartNavigation: boolean;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
    startWithWindows: false,
    startMinimized: false,
    // Off unless the user turns it on: it shares game/job status on Discord.
    rpcEnabled: false,
    autoStartNavigation: false,
};
