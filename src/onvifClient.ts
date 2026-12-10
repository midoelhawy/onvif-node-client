import type { OnvifClientOptions } from "./types/options.js";
import type {
    CameraDeviceInformation,
    SetSystemDateAndTimeOptions,
    SyncSystemDateAndTimeAttempt,
    SyncSystemDateAndTimeOptions,
    SyncSystemDateAndTimeResult,
    SystemDateAndTime
} from "./types/device.js";
import type { AudioOutputConfiguration, DigitalInput, DigitalInputState, MediaProfile, MediaProfileSummary, OnvifOsd, RelayLogicalState, RelayOutput, RelayOutputSettings, RelayState, StreamUri, VideoSourceSummary } from "./types/media.js";
import { eventMessageToJson } from "./core/eventsParser.js";
import type { OnvifServices } from "./types/services.js";
import { DeviceService } from "./services/deviceService.js";
import { MediaService } from "./services/mediaService.js";
import { EventsService } from "./services/eventsService.js";
import { DeviceIoService } from "./services/deviceIoService.js";
import { ImagingService, type ImagingSettingsSummary } from "./services/imagingService.js";
import { PtzService } from "./services/ptzService.js";
import { AnalyticsService } from "./services/analyticsService.js";
import { OnvifTransport } from "./transport/transport.js";
import type { EventListenerOptions, EventMessage, PullMessagesResult, PullPointSubscription } from "./types/events.js";
import { parseCapabilityEndpointsFromGetCapabilitiesXml } from "./core/capabilitiesParse.js";
import type { OnvifServiceDirectoryEntry } from "./services/deviceService.js";
import { probeRtspBackchannelDescribe, type RtspBackchannelProbeResult } from "./core/rtspBackchannelProbe.js";
import type { OnvifRequestOptions } from "./types/transport.js";
import {
    buildTimeZoneAlignAttempts,
    detectTimeZoneStyle,
    formatHostGmtOffsetTimeZone,
    toLocalDateTimeParts,
    wallClockSkewMs
} from "./core/onvifTimeZone.js";
type TriggerListenOptions = {
    signal?: AbortSignal;
    pullTimeout?: string;
    requestTimeoutMs?: number;
};
export class OnvifClient {
    readonly options: Required<Pick<OnvifClientOptions, "host">> & OnvifClientOptions;
    private readonly transport: OnvifTransport;
    private services?: OnvifServices;
    private deviceSvc?: DeviceService;
    private mediaSvc?: MediaService;
    private eventsSvc?: EventsService;
    private deviceIoSvc?: DeviceIoService | null;
    private imagingSvc?: ImagingService | null;
    private ptzSvc?: PtzService | null;
    private analyticsSvc?: AnalyticsService | null;
    constructor(opts: OnvifClientOptions) {
        this.options = { ...opts };
        this.transport = new OnvifTransport(opts);
    }
    async init(): Promise<void> {
        const deviceXAddr = this.buildDefaultDeviceXAddr();
        this.services = { device: deviceXAddr };
        this.deviceSvc = new DeviceService(this.transport, this.services);
        const caps = await this.deviceSvc.getCapabilities(this.options.timeoutMs === undefined ? undefined : { timeoutMs: this.options.timeoutMs });
        if (caps.mediaXAddr) {
            const normalized = this.normalizeXAddr(caps.mediaXAddr);
            this.services.media = normalized;
            this.mediaSvc = new MediaService(this.transport, normalized);
        }
        if (caps.eventsXAddr) {
            const normalized = this.normalizeXAddr(caps.eventsXAddr);
            this.services.events = normalized;
            this.eventsSvc = new EventsService(this.transport, normalized);
        }
        if (caps.analyticsXAddr) {
            this.services.analytics = this.normalizeXAddr(caps.analyticsXAddr);
        }
    }
    async getDeviceInformation(): Promise<CameraDeviceInformation> {
        await this.ensureInit();
        return this.deviceSvc!.getDeviceInformation();
    }
    /** Read camera clock / NTP mode (`GetSystemDateAndTime`). */
    async getSystemDateAndTime(opts?: OnvifRequestOptions): Promise<SystemDateAndTime> {
        await this.ensureInit();
        return this.deviceSvc!.getSystemDateAndTime(opts);
    }
    /** Set camera clock or switch to NTP (`SetSystemDateAndTime`). */
    async setSystemDateAndTime(params: SetSystemDateAndTimeOptions, opts?: OnvifRequestOptions): Promise<void> {
        await this.ensureInit();
        return this.deviceSvc!.setSystemDateAndTime(params, opts);
    }
    /**
     * Fix a broken camera clock by pushing host (or explicit) UTC time in Manual mode.
     * By default also aligns TZ/DST (`alignTimeZoneToHost: true`) so the video OSD local
     * hour matches the host — keeping a winter TZ (e.g. CET-1) makes the UI look “ok”
     * while the OSD stays one hour off.
     */
    async syncSystemDateAndTime(opts?: SyncSystemDateAndTimeOptions & OnvifRequestOptions): Promise<SyncSystemDateAndTimeResult> {
        await this.ensureInit();
        const reqOpts: OnvifRequestOptions | undefined =
            opts?.timeoutMs === undefined && opts?.soapAction === undefined
                ? undefined
                : {
                    ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs }),
                    ...(opts?.soapAction === undefined ? {} : { soapAction: opts.soapAction })
                };
        const syncAt = opts?.date ?? new Date();
        const maxUtcSkewMs = opts?.maxUtcSkewMs ?? 5000;
        const maxLocalSkewMs = opts?.maxLocalSkewMs ?? 90_000;
        const align = opts?.alignTimeZoneToHost !== false;
        const dateTimeType = opts?.dateTimeType ?? "Manual";

        const current = await this.deviceSvc!.getSystemDateAndTime(reqOpts);
        const attemptsPlan: Array<{ label: string; timeZone?: string; daylightSavings: boolean }> = [];

        if (opts?.timeZone !== undefined || opts?.daylightSavings !== undefined) {
            attemptsPlan.push({
                label: "explicit",
                ...(opts.timeZone === undefined ? {} : { timeZone: opts.timeZone }),
                daylightSavings: opts.daylightSavings ?? false
            });
        }
        else if (align) {
            for (const a of buildTimeZoneAlignAttempts(syncAt, current.timeZone, opts?.timeZoneStyle)) {
                attemptsPlan.push(a);
            }
        }
        else {
            const preserve = opts?.preserveCameraSettings !== false;
            attemptsPlan.push({
                label: preserve ? "preserve" : "utc-only",
                ...(preserve && current.timeZone !== undefined ? { timeZone: current.timeZone } : {}),
                daylightSavings: preserve ? (current.daylightSavings ?? false) : false
            });
        }

        const attemptResults: SyncSystemDateAndTimeAttempt[] = [];
        let best: SystemDateAndTime = current;
        let bestUtcSkew: number | undefined;
        let bestLocalSkew: number | undefined;
        let bestOk = false;

        for (const plan of attemptsPlan) {
            const now = opts?.date ?? new Date();
            await this.deviceSvc!.setSystemDateAndTime(
                {
                    dateTimeType,
                    daylightSavings: plan.daylightSavings,
                    ...(plan.timeZone === undefined ? {} : { timeZone: plan.timeZone }),
                    utcDateTime: now
                },
                reqOpts
            );
            // Second write helps firmwares that apply TZ only on a subsequent SetSystemDateAndTime.
            await this.deviceSvc!.setSystemDateAndTime(
                {
                    dateTimeType,
                    daylightSavings: plan.daylightSavings,
                    ...(plan.timeZone === undefined ? {} : { timeZone: plan.timeZone }),
                    utcDateTime: opts?.date ?? new Date()
                },
                reqOpts
            );

            const after = await this.deviceSvc!.getSystemDateAndTime(reqOpts);
            const hostNow = new Date();
            const utcSkewMs = after.utc ? after.utc.getTime() - hostNow.getTime() : undefined;
            const localSkewMs = after.localDateTime
                ? wallClockSkewMs(after.localDateTime, toLocalDateTimeParts(hostNow))
                : undefined;
            attemptResults.push({
                label: plan.label,
                ...(plan.timeZone === undefined ? {} : { timeZone: plan.timeZone }),
                daylightSavings: plan.daylightSavings,
                ...(utcSkewMs === undefined ? {} : { utcSkewMs }),
                ...(localSkewMs === undefined ? {} : { localSkewMs })
            });

            const utcOk = utcSkewMs === undefined || Math.abs(utcSkewMs) <= maxUtcSkewMs;
            const localOk = localSkewMs === undefined || Math.abs(localSkewMs) <= maxLocalSkewMs;
            const ok = utcOk && localOk;
            best = after;
            bestUtcSkew = utcSkewMs;
            bestLocalSkew = localSkewMs;
            bestOk = ok;
            if (ok)
                break;
        }

        return {
            ...best,
            sync: {
                ok: bestOk,
                hostUtc: (opts?.date ?? new Date()).toISOString(),
                ...(bestUtcSkew === undefined ? {} : { utcSkewMs: bestUtcSkew }),
                ...(bestLocalSkew === undefined ? {} : { localSkewMs: bestLocalSkew }),
                attempts: attemptResults
            }
        };
    }
    /**
     * Reboot the camera (`SystemReboot`).
     * Returns an optional device `Message`. Some firmwares close the connection instead of
     * answering — that usually still means reboot started.
     */
    async systemReboot(opts?: OnvifRequestOptions): Promise<{ message?: string }> {
        await this.ensureInit();
        return this.deviceSvc!.systemReboot(opts);
    }
    async getProfiles(): Promise<MediaProfileSummary[]> {
        await this.ensureInit();
        if (!this.mediaSvc)
            return [];
        return this.mediaSvc.getProfilesSummary({ timeoutMs: 20000 });
    }
    async getProfilesDetailed(): Promise<MediaProfile[]> {
        await this.ensureInit();
        if (!this.mediaSvc)
            return [];
        return this.mediaSvc.getProfiles({ timeoutMs: 20000 });
    }
    async getStreams(): Promise<StreamUri[]> {
        await this.ensureInit();
        if (!this.mediaSvc)
            return [];
        return this.mediaSvc.getAllStreamUris({ timeoutMs: 25000 });
    }
    async createPullPointSubscription(opts?: {
        initialTerminationTime?: string;
        timeoutMs?: number;
    }): Promise<PullPointSubscription | undefined> {
        await this.ensureInit();
        if (!this.eventsSvc || !this.services?.events)
            return undefined;
        const sub = await this.eventsSvc.createPullPointSubscription({
            initialTerminationTime: opts?.initialTerminationTime ?? "PT60S",
            timeoutMs: opts?.timeoutMs ?? 20000
        });
        const normalized = this.normalizeXAddr(sub.referenceAddress);
        return { ...sub, referenceAddress: normalized };
    }
    async pullMessages(pullPointXAddr: string, opts?: {
        timeout?: string;
        messageLimit?: number;
        timeoutMs?: number;
    }): Promise<PullMessagesResult | undefined> {
        await this.ensureInit();
        if (!this.eventsSvc)
            return undefined;
        return this.eventsSvc.pullMessages(pullPointXAddr, { timeoutMs: 25000, ...opts });
    }
    async *listenToEvents(opts?: EventListenerOptions & {
        signal?: AbortSignal;
    }): AsyncGenerator<NonNullable<PullMessagesResult["messages"]>[number], void, void> {
        await this.ensureInit();
        if (!this.eventsSvc)
            return;
        const signal = opts?.signal;
        const initialTerminationTime = opts?.initialTerminationTime ?? "PT60S";
        const pullTimeout = opts?.pullTimeout ?? "PT5S";
        const messageLimit = opts?.messageLimit ?? 10;
        const requestTimeoutMs = opts?.requestTimeoutMs ?? 25000;
        let pullPoint: string | undefined;
        while (!signal?.aborted) {
            if (!pullPoint) {
                const sub = await this.createPullPointSubscription({ initialTerminationTime, timeoutMs: requestTimeoutMs });
                if (!sub?.referenceAddress)
                    return;
                pullPoint = sub.referenceAddress;
            }
            try {
                const res = await this.pullMessages(pullPoint, {
                    timeout: pullTimeout,
                    messageLimit,
                    timeoutMs: requestTimeoutMs
                });
                const msgs = res?.messages ?? [];
                for (const m of msgs) {
                    if (signal?.aborted)
                        return;
                    yield m;
                }
            }
            catch (err) {
                pullPoint = undefined;
                await sleep(500);
            }
        }
    }
    getResolvedServices(): OnvifServices | undefined {
        return this.services ? { ...this.services } : undefined;
    }
    normalizeServiceUrl(xaddr: string): string {
        return this.normalizeXAddr(xaddr);
    }
    async getAdvertisedCapabilityEndpoints(): Promise<Array<{
        scope: string;
        xAddr: string;
        normalizedXAddr: string;
    }>> {
        await this.ensureInit();
        const xml = await this.deviceSvc!.getCapabilitiesResponseXml(this.options.timeoutMs === undefined ? undefined : { timeoutMs: this.options.timeoutMs });
        const list = parseCapabilityEndpointsFromGetCapabilitiesXml(xml);
        return list.map((e) => ({
            scope: e.scope,
            xAddr: e.xAddr,
            normalizedXAddr: this.normalizeXAddr(e.xAddr)
        }));
    }
    async getServiceDirectory(): Promise<OnvifServiceDirectoryEntry[] | undefined> {
        await this.ensureInit();
        return this.deviceSvc!.getServices(this.options.timeoutMs === undefined ? undefined : { timeoutMs: this.options.timeoutMs });
    }
    async getAudioOutputSummaries(): Promise<Array<{
        token: string;
    }>> {
        const dio = await this.deviceIo();
        if (!dio)
            return [];
        try {
            return await dio.getAudioOutputs({ timeoutMs: 20000 });
        }
        catch {
            return [];
        }
    }
    async getRelayOutputs(opts?: OnvifRequestOptions): Promise<RelayOutput[]> {
        const dio = await this.requireDeviceIo();
        return dio.getRelayOutputs(opts);
    }
    async setRelayOutputSettings(token: string, settings: RelayOutputSettings, opts?: OnvifRequestOptions): Promise<void> {
        const dio = await this.requireDeviceIo();
        return dio.setRelayOutputSettings(token, settings, opts);
    }
    /**
     * `active` energizes the relay. `inactive` returns it to the configured idle state.
     * On a bistable output this latches until the next call.
     */
    async setRelayOutputState(token: string, logicalState: RelayLogicalState, opts?: OnvifRequestOptions): Promise<void> {
        const dio = await this.requireDeviceIo();
        return dio.setRelayOutputState(token, logicalState, opts);
    }
    /**
     * Current relay logical state (`active` or `inactive`) from the ONVIF property event.
     * One short pull-point read, then the subscription is closed.
     */
    async getRelayStates(opts?: OnvifRequestOptions): Promise<RelayState[]> {
        const byToken = new Map<string, RelayLogicalState>();
        for (const message of await this.readTriggerSnapshot(opts?.timeoutMs ?? 8000)) {
            const state = relayStateFromMessage(message);
            if (state)
                byToken.set(state.token, state.logicalState);
        }
        return [...byToken].map(([token, logicalState]) => ({ token, logicalState }));
    }
    /**
     * Live relay changes. The first events are the current state; later events are transitions.
     * The subscription is renewed while the iterator runs and closed when it stops.
     * Pass `signal` from an AbortController to end the listen.
     */
    async *listenToRelayStates(opts?: TriggerListenOptions): AsyncGenerator<RelayState, void, void> {
        for await (const message of this.listenToTriggerMessages(opts)) {
            const state = relayStateFromMessage(message);
            if (state)
                yield state;
        }
    }
    /**
     * Current logical state of each digital input. One short pull-point read, then the subscription is closed.
     * `active` means the input is asserted; `inactive` means it is at rest.
     */
    async getDigitalInputStates(opts?: OnvifRequestOptions): Promise<DigitalInputState[]> {
        const byToken = new Map<string, DigitalInputState["logicalState"]>();
        for (const message of await this.readTriggerSnapshot(opts?.timeoutMs ?? 8000)) {
            const state = digitalInputStateFromMessage(message);
            if (state)
                byToken.set(state.token, state.logicalState);
        }
        return [...byToken].map(([token, logicalState]) => ({ token, logicalState }));
    }
    /**
     * Live digital-input changes. The first events are the current state; later events are transitions.
     * Pass `signal` from an AbortController to end the listen.
     */
    async *listenToDigitalInputStates(opts?: TriggerListenOptions): AsyncGenerator<DigitalInputState, void, void> {
        for await (const message of this.listenToTriggerMessages(opts)) {
            const state = digitalInputStateFromMessage(message);
            if (state)
                yield state;
        }
    }
    async getDigitalInputs(opts?: OnvifRequestOptions): Promise<DigitalInput[]> {
        const dio = await this.requireDeviceIo();
        return dio.getDigitalInputs(opts);
    }
    async getVideoSources(opts?: OnvifRequestOptions): Promise<VideoSourceSummary[]> {
        await this.ensureInit();
        if (!this.mediaSvc)
            return [];
        return this.mediaSvc.getVideoSources(opts);
    }
    async getSnapshotUri(profileToken: string, opts?: OnvifRequestOptions): Promise<string | undefined> {
        await this.ensureInit();
        if (!this.mediaSvc)
            return undefined;
        return this.mediaSvc.getSnapshotUri(profileToken, opts);
    }
    async getOsds(opts?: OnvifRequestOptions & {
        configurationToken?: string;
    }): Promise<OnvifOsd[]> {
        await this.ensureInit();
        if (!this.mediaSvc)
            throw new Error("Device has no Media service");
        return this.mediaSvc.getOsds(opts?.configurationToken, opts);
    }
    async setOsd(osd: OnvifOsd, opts?: OnvifRequestOptions): Promise<void> {
        await this.ensureInit();
        if (!this.mediaSvc)
            throw new Error("Device has no Media service");
        return this.mediaSvc.setOsd(osd, opts);
    }
    async createOsd(osd: OnvifOsd, opts?: OnvifRequestOptions): Promise<string> {
        await this.ensureInit();
        if (!this.mediaSvc)
            throw new Error("Device has no Media service");
        return this.mediaSvc.createOsd(osd, opts);
    }
    async deleteOsd(token: string, opts?: OnvifRequestOptions): Promise<void> {
        await this.ensureInit();
        if (!this.mediaSvc)
            throw new Error("Device has no Media service");
        return this.mediaSvc.deleteOsd(token, opts);
    }
    async getImagingSettings(videoSourceToken: string, opts?: OnvifRequestOptions): Promise<ImagingSettingsSummary> {
        const imaging = await this.imaging();
        if (!imaging)
            throw new Error("Device has no Imaging service");
        return imaging.getImagingSettings(videoSourceToken, opts);
    }
    async getPtzConfigurations(opts?: OnvifRequestOptions): Promise<Array<{
        token: string;
        name?: string;
    }>> {
        const ptz = await this.ptz();
        if (!ptz)
            throw new Error("Device has no PTZ service");
        return ptz.getConfigurations(opts);
    }
    async getAnalyticsModules(opts?: OnvifRequestOptions): Promise<Array<{
        type?: string;
        name?: string;
    }>> {
        const analytics = await this.analytics();
        if (!analytics)
            throw new Error("Device has no Analytics service");
        return analytics.getAnalyticsModules(opts);
    }
    async getAudioOutputConfigurations(opts?: OnvifRequestOptions): Promise<AudioOutputConfiguration[]> {
        await this.ensureInit();
        if (!this.mediaSvc)
            return [];
        return this.mediaSvc.getAudioOutputConfigurations(opts);
    }
    async setAudioOutputConfiguration(config: AudioOutputConfiguration, opts?: OnvifRequestOptions & {
        forcePersistence?: boolean;
    }): Promise<void> {
        await this.ensureInit();
        if (!this.mediaSvc)
            throw new Error("Device has no Media service");
        return this.mediaSvc.setAudioOutputConfiguration(config, opts);
    }
    async probeRtspAudioBackchannel(opts?: {
        profileToken?: string;
        rtspUrl?: string;
        timeoutMs?: number;
    }): Promise<RtspBackchannelProbeResult | undefined> {
        await this.ensureInit();
        let uri = opts?.rtspUrl;
        if (!uri) {
            const streams = await this.getStreams();
            const pick = opts?.profileToken
                ? streams.find((s) => s.profileToken === opts.profileToken)
                : streams.find((s) => Boolean(s.uri)) ?? streams[0];
            uri = pick?.uri;
        }
        if (!uri)
            return undefined;
        return probeRtspBackchannelDescribe(uri, { timeoutMs: opts?.timeoutMs ?? 10000 });
    }
    private async readTriggerSnapshot(timeoutMs: number): Promise<EventMessage[]> {
        await this.ensureInit();
        if (!this.eventsSvc)
            throw new Error("Device has no Events service");
        const sub = await this.createPullPointSubscription({ initialTerminationTime: "PT10S", timeoutMs });
        if (!sub?.referenceAddress)
            throw new Error("Events subscription was not created");
        try {
            const pulled = await this.pullMessages(sub.referenceAddress, {
                timeout: "PT1S",
                messageLimit: 50,
                timeoutMs
            });
            return pulled?.messages ?? [];
        }
        finally {
            await this.eventsSvc.unsubscribe(sub.referenceAddress, { timeoutMs }).catch(() => undefined);
        }
    }
    private async *listenToTriggerMessages(opts?: TriggerListenOptions): AsyncGenerator<EventMessage, void, void> {
        await this.ensureInit();
        if (!this.eventsSvc)
            throw new Error("Device has no Events service");
        const signal = opts?.signal;
        const pullTimeout = opts?.pullTimeout ?? "PT5S";
        const requestTimeoutMs = opts?.requestTimeoutMs ?? 20000;
        const termination = "PT60S";
        let pullPoint: string | undefined;
        let renewAt = 0;
        const close = async (): Promise<void> => {
            const current = pullPoint;
            pullPoint = undefined;
            if (current)
                await this.eventsSvc?.unsubscribe(current, { timeoutMs: requestTimeoutMs }).catch(() => undefined);
        };
        try {
            while (!signal?.aborted) {
                if (!pullPoint) {
                    const sub = await this.createPullPointSubscription({
                        initialTerminationTime: termination,
                        timeoutMs: requestTimeoutMs
                    });
                    if (!sub?.referenceAddress)
                        throw new Error("Events subscription was not created");
                    pullPoint = sub.referenceAddress;
                    renewAt = Date.now() + 40_000;
                }
                else if (Date.now() >= renewAt) {
                    try {
                        await this.eventsSvc.renew(pullPoint, termination, { timeoutMs: requestTimeoutMs });
                        renewAt = Date.now() + 40_000;
                    }
                    catch {
                        await close();
                        continue;
                    }
                }
                try {
                    const pulled = await this.pullMessages(pullPoint, {
                        timeout: pullTimeout,
                        messageLimit: 20,
                        timeoutMs: requestTimeoutMs
                    });
                    for (const message of pulled?.messages ?? []) {
                        if (signal?.aborted)
                            return;
                        yield message;
                    }
                }
                catch {
                    await close();
                    await sleep(500);
                }
            }
        }
        finally {
            await close();
        }
    }
    private async deviceIo(): Promise<DeviceIoService | undefined> {
        await this.ensureInit();
        if (this.deviceIoSvc !== undefined)
            return this.deviceIoSvc ?? undefined;
        const xml = await this.deviceSvc!.getCapabilitiesResponseXml(this.options.timeoutMs === undefined ? undefined : { timeoutMs: this.options.timeoutMs });
        const endpoints = parseCapabilityEndpointsFromGetCapabilitiesXml(xml);
        let found = endpoints.find((e) => e.scope === "Extension/DeviceIO" || e.scope === "DeviceIO");
        if (!found) {
            const dir = await this.getServiceDirectory();
            const fromServices = dir?.find((s) => /deviceIO\/wsdl/i.test(s.namespace));
            if (fromServices)
                found = { scope: "DeviceIO", xAddr: fromServices.xAddr };
        }
        if (!found) {
            this.deviceIoSvc = null;
            return undefined;
        }
        this.deviceIoSvc = new DeviceIoService(this.transport, this.normalizeXAddr(found.xAddr));
        return this.deviceIoSvc;
    }
    private async requireDeviceIo(): Promise<DeviceIoService> {
        const dio = await this.deviceIo();
        if (!dio)
            throw new Error("Device has no DeviceIO service");
        return dio;
    }
    private async imaging(): Promise<ImagingService | undefined> {
        await this.ensureInit();
        if (this.imagingSvc !== undefined)
            return this.imagingSvc ?? undefined;
        const endpoints = await this.getAdvertisedCapabilityEndpoints();
        const found = endpoints.find((e) => e.scope === "Imaging");
        if (!found) {
            this.imagingSvc = null;
            return undefined;
        }
        this.imagingSvc = new ImagingService(this.transport, found.normalizedXAddr);
        return this.imagingSvc;
    }
    private async ptz(): Promise<PtzService | undefined> {
        await this.ensureInit();
        if (this.ptzSvc !== undefined)
            return this.ptzSvc ?? undefined;
        const endpoints = await this.getAdvertisedCapabilityEndpoints();
        const found = endpoints.find((e) => e.scope === "PTZ");
        if (!found) {
            this.ptzSvc = null;
            return undefined;
        }
        this.ptzSvc = new PtzService(this.transport, found.normalizedXAddr);
        return this.ptzSvc;
    }
    private async analytics(): Promise<AnalyticsService | undefined> {
        await this.ensureInit();
        if (this.analyticsSvc !== undefined)
            return this.analyticsSvc ?? undefined;
        const xaddr = this.services?.analytics;
        if (!xaddr) {
            this.analyticsSvc = null;
            return undefined;
        }
        this.analyticsSvc = new AnalyticsService(this.transport, xaddr);
        return this.analyticsSvc;
    }
    private async ensureInit(): Promise<void> {
        if (this.deviceSvc)
            return;
        await this.init();
    }
    private buildDefaultDeviceXAddr(): string {
        const port = this.options.port ?? (this.options.secure ? 443 : 80);
        const basePath = this.options.path ?? "/onvif";
        const scheme = this.options.secure ? "https" : "http";
        const trimmed = basePath.endsWith("/") ? basePath.slice(0, -1) : basePath;
        return `${scheme}://${this.options.host}:${port}${trimmed}/device_service`;
    }
    private normalizeXAddr(xaddr: string): string {
        try {
            const u = new URL(xaddr);
            const scheme = this.options.secure ? "https" : "http";
            const port = this.options.port ?? (this.options.secure ? 443 : 80);
            const host = this.options.host;
            if (u.hostname === host && (u.port ? Number(u.port) === port : true) && u.protocol.replace(":", "") === scheme) {
                return xaddr;
            }
            return `${scheme}://${host}:${port}${u.pathname}${u.search}`;
        }
        catch {
            return xaddr;
        }
    }
}
export type { OnvifClientOptions } from "./types/options.js";
export {
    formatHostGmtOffsetTimeZone,
    detectTimeZoneStyle,
    buildTimeZoneAlignAttempts,
    parsePosixStdUtcPlusMinutes
} from "./core/onvifTimeZone.js";

function relayStateFromMessage(message: EventMessage): RelayState | undefined {
    const event = eventMessageToJson(message);
    if (!event.topic || !/\/Relay$/i.test(event.topic))
        return undefined;
    const token = event.source?.find((item) => item.name === "RelayToken")?.value;
    const state = event.data?.find((item) => item.name === "LogicalState")?.value;
    if (!token || (state !== "active" && state !== "inactive"))
        return undefined;
    return { token, logicalState: state };
}
function digitalInputStateFromMessage(message: EventMessage): DigitalInputState | undefined {
    const event = eventMessageToJson(message);
    if (!event.topic || !/\/DigitalInput$/i.test(event.topic))
        return undefined;
    const token = event.source?.find((item) => item.name === "InputToken")?.value;
    const raw = event.data?.find((item) => item.name === "LogicalState")?.value?.trim().toLowerCase();
    if (!token || raw === undefined)
        return undefined;
    if (raw === "true" || raw === "1" || raw === "active")
        return { token, logicalState: "active" };
    if (raw === "false" || raw === "0" || raw === "inactive")
        return { token, logicalState: "inactive" };
    return undefined;
}
function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
