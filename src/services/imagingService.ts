import { buildSoapEnvelope, throwIfSoapFault } from "../core/soap.js";
import { extractTagText } from "../core/xml.js";
import type { OnvifRequestOptions } from "../types/transport.js";
import type { OnvifTransport } from "../transport/transport.js";
export interface ImagingSettingsSummary {
    brightness?: number;
    contrast?: number;
    colorSaturation?: number;
    sharpness?: number;
    irCutFilter?: string;
    focusMode?: string;
}
export class ImagingService {
    constructor(private readonly transport: OnvifTransport, private readonly imagingXAddr: string) { }
    async getImagingSettings(videoSourceToken: string, opts?: OnvifRequestOptions): Promise<ImagingSettingsSummary> {
        const body = `<timg:GetImagingSettings xmlns:timg="http://www.onvif.org/ver20/imaging/wsdl">
  <timg:VideoSourceToken>${escapeXml(videoSourceToken)}</timg:VideoSourceToken>
</timg:GetImagingSettings>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: { timg: "http://www.onvif.org/ver20/imaging/wsdl" }
        });
        const res = await this.transport.post(this.imagingXAddr, xml, {
            soapAction: opts?.soapAction ?? "http://www.onvif.org/ver20/imaging/wsdl/GetImagingSettings",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        const brightness = toNumber(extractTagText(res.text, "Brightness"));
        const contrast = toNumber(extractTagText(res.text, "Contrast"));
        const colorSaturation = toNumber(extractTagText(res.text, "ColorSaturation"));
        const sharpness = toNumber(extractTagText(res.text, "Sharpness"));
        const irCutFilter = extractTagText(res.text, "IrCutFilter");
        const focusMode = extractTagText(res.text, "AutoFocusMode");
        const out: ImagingSettingsSummary = {};
        if (brightness !== undefined)
            out.brightness = brightness;
        if (contrast !== undefined)
            out.contrast = contrast;
        if (colorSaturation !== undefined)
            out.colorSaturation = colorSaturation;
        if (sharpness !== undefined)
            out.sharpness = sharpness;
        if (irCutFilter !== undefined)
            out.irCutFilter = irCutFilter;
        if (focusMode !== undefined)
            out.focusMode = focusMode;
        return out;
    }
}
function toNumber(v: string | undefined): number | undefined {
    if (v == null)
        return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
}
function escapeXml(s: string): string {
    return s
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}
