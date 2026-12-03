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
