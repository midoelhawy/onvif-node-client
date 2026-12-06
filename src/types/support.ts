import type { CameraDeviceInformation } from "./device.js";
import type { DigitalInput, MediaProfile, OnvifOsd, RelayOutput, StreamUri } from "./media.js";
import type { RtspBackchannelProbeResult } from "../core/rtspBackchannelProbe.js";
export type OnvifFeatureName = "video" | "microphone" | "speaker" | "snapshot" | "imaging" | "osd" | "relays" | "digitalInputs" | "ptz" | "events" | "analytics";
/** One row of the support report: the device can do this, or it cannot. */
export interface OnvifFeatureStatus {
    name: OnvifFeatureName;
    supported: boolean;
    summary: string;
}
export type OnvifCapabilityEndpointSummary = {
    scope: string;
    xAddr: string;
    normalizedXAddr: string;
};
export type OnvifServiceDirectorySummary = {
    namespace: string;
    version?: string;
    xAddr: string;
    normalizedXAddr: string;
};
export type OnvifBackchannelSupport = {
    supported: boolean;
    rtspUrl?: string;
    g711?: "PCMU" | "PCMA";
    probe?: RtspBackchannelProbeResult;
    notes: string[];
};
export interface OnvifDeviceSupportReport {
    reachable: boolean;
    error?: string;
    device?: CameraDeviceInformation;
    resolvedServices?: {
        device?: string;
        media?: string;
        events?: string;
        analytics?: string;
    };
    capabilityEndpoints: OnvifCapabilityEndpointSummary[];
    serviceDirectory?: OnvifServiceDirectorySummary[];
    profiles: MediaProfile[];
    streams: StreamUri[];
    audioOutputs: Array<{
        token: string;
    }>;
    backchannel: OnvifBackchannelSupport;
    /** Yes/no for each capability that was probed. */
    features: OnvifFeatureStatus[];
    relays: RelayOutput[];
    digitalInputs: DigitalInput[];
    osds: OnvifOsd[];
    hints: string[];
    probedAt: string;
}
