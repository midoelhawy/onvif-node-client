export interface MediaProfileSummary {
    token: string;
    name?: string;
}
export interface MediaProfile extends MediaProfileSummary {
    video?: {
        encoding?: string;
        width?: number;
        height?: number;
        frameRateLimit?: number;
    };
    audio?: {
        sourceToken?: string;
        encoderToken?: string;
        encoding?: string;
        bitrate?: number;
    };
}
export interface StreamUri {
    profileToken: string;
    uri: string;
    invalidAfterConnect?: boolean;
    invalidAfterReboot?: boolean;
    timeout?: string;
}
/** Media `GetAudioOutputConfigurations` entry, including half-duplex `SendPrimacy`. */
export interface AudioOutputConfiguration {
    token: string;
    name?: string;
    useCount?: number;
    outputToken?: string;
    /** e.g. `www.onvif.org/ver20/HalfDuplex/Server` or `.../Client` */
    sendPrimacy?: string;
    outputLevel?: number;
}
export interface VideoSourceSummary {
    token: string;
    framerate?: number;
    width?: number;
    height?: number;
}
/** ONVIF Media OSD. `token` is omitted when creating a new overlay. */
export interface OnvifOsd {
    token?: string;
    videoSourceConfigurationToken: string;
    /** `Text`, `Image`, or a vendor value. */
    type: string;
    position?: {
        type: string;
        pos?: {
            x: number;
            y: number;
        };
    };
    textString?: {
        /** `Plain`, `Date`, `Time`, or `DateAndTime`. */
        type: string;
        plainText?: string;
        dateFormat?: string;
        timeFormat?: string;
        fontSize?: number;
    };
    image?: {
        imgPath: string;
    };
}
export type RelayMode = "Monostable" | "Bistable";
export type RelayIdleState = "open" | "closed";
export type RelayLogicalState = "active" | "inactive";
/** Live ONVIF logical state of one relay. `active` means the output is energized. */
export interface RelayState {
    token: string;
    logicalState: RelayLogicalState;
}
export interface RelayOutput {
    token: string;
    mode?: RelayMode;
    /** ISO-8601 duration, for example `PT10S`. */
    delayTime?: string;
    idleState?: RelayIdleState;
}
export interface RelayOutputSettings {
    mode: RelayMode;
    delayTime: string;
    idleState: RelayIdleState;
}
export interface DigitalInput {
    token: string;
    idleState?: RelayIdleState;
}
/** Live logical state of one digital input. `active` means the input is asserted. */
export interface DigitalInputState {
    token: string;
    logicalState: "active" | "inactive";
}
