import { OnvifClient } from "../onvifClient.js";
import type { AudioOutputConfiguration } from "../types/media.js";
import type { OnvifClientOptions } from "../types/options.js";

/** ONVIF half-duplex mode in which the client may send backchannel audio. */
export const CLIENT_SEND_PRIMACY = "www.onvif.org/ver20/HalfDuplex/Client";

/** True only for the mode in which ONVIF forbids client backchannel audio. */
export function isServerSendPrimacy(value: string | undefined): boolean {
    return /\/HalfDuplex\/Server$/i.test((value ?? "").trim());
}

/**
 * For half-duplex outputs currently on `SendPrimacy=Server` (Tonmind K36T), switch to
 * `Client` so the speaker plays backchannel audio, and return a restore function.
 *
 * Outputs on `Client`, `Auto`, or with no SendPrimacy are not written. A runtime
 * Set is tried first; `ForcePersistence` is used only if the device ignores it.
 * Anything already changed is restored if a later Set throws.
 */
export async function engageClientSendPrimacy(opts: OnvifClientOptions): Promise<() => Promise<void>> {
    const client = new OnvifClient(opts);
    await client.init();
    let configs: AudioOutputConfiguration[] = [];
    try {
        configs = await client.getAudioOutputConfigurations();
    }
    catch {
        return async () => undefined;
    }
    const previous: Array<{ config: AudioOutputConfiguration; persisted: boolean }> = [];
    const restore = async (): Promise<void> => {
        for (const item of previous.reverse()) {
            await client.setAudioOutputConfiguration(item.config, { forcePersistence: item.persisted }).catch(() => undefined);
        }
        previous.length = 0;
    };
    try {
        for (const cfg of configs) {
            if (!isServerSendPrimacy(cfg.sendPrimacy))
                continue;
            const next = { ...cfg, sendPrimacy: CLIENT_SEND_PRIMACY };
            await client.setAudioOutputConfiguration(next, { forcePersistence: false });
            let persisted = false;
            const readback = await client.getAudioOutputConfigurations().catch(() => []);
            const applied = readback.find((c) => c.token === cfg.token);
            if (isServerSendPrimacy(applied?.sendPrimacy)) {
                await client.setAudioOutputConfiguration(next, { forcePersistence: true });
                persisted = true;
            }
            previous.push({ config: cfg, persisted });
        }
    }
    catch (e) {
        await restore();
        throw e;
    }
    return restore;
}
