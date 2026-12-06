import { buildSoapEnvelope, throwIfSoapFault } from "../core/soap.js";
import { extractAttribute, extractElements, extractTagText } from "../core/xml.js";
import type { OnvifRequestOptions } from "../types/transport.js";
import type { OnvifTransport } from "../transport/transport.js";
export interface AnalyticsModuleSummary {
    type?: string;
    name?: string;
}
export class AnalyticsService {
    constructor(private readonly transport: OnvifTransport, private readonly analyticsXAddr: string) { }
    async getAnalyticsModules(opts?: OnvifRequestOptions): Promise<AnalyticsModuleSummary[]> {
        const body = `<tan:GetAnalyticsModules xmlns:tan="http://www.onvif.org/ver20/analytics/wsdl"/>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: { tan: "http://www.onvif.org/ver20/analytics/wsdl" }
        });
        const res = await this.transport.post(this.analyticsXAddr, xml, {
            soapAction: opts?.soapAction ?? "http://www.onvif.org/ver20/analytics/wsdl/GetAnalyticsModules",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        return extractElements(res.text, "AnalyticsModule").map(({ openTag, innerXml }) => {
            const type = extractAttribute(openTag, "Type") ?? extractTagText(innerXml, "Type");
            const name = extractTagText(innerXml, "Name");
            const out: AnalyticsModuleSummary = {};
            if (type)
                out.type = type;
            if (name)
                out.name = name;
            return out;
        });
    }
}
