import { buildSoapEnvelope, throwIfSoapFault } from "../core/soap.js";
import { extractAttribute, extractElements, extractTagText } from "../core/xml.js";
import type { OnvifRequestOptions } from "../types/transport.js";
import type { OnvifTransport } from "../transport/transport.js";
export interface PtzConfigurationSummary {
    token: string;
    name?: string;
}
export class PtzService {
    constructor(private readonly transport: OnvifTransport, private readonly ptzXAddr: string) { }
    async getConfigurations(opts?: OnvifRequestOptions): Promise<PtzConfigurationSummary[]> {
        const body = `<tptz:GetConfigurations xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"/>`;
        const xml = buildSoapEnvelope({
            body,
            extraXmlns: { tptz: "http://www.onvif.org/ver20/ptz/wsdl" }
        });
        const res = await this.transport.post(this.ptzXAddr, xml, {
            soapAction: opts?.soapAction ?? "http://www.onvif.org/ver20/ptz/wsdl/GetConfigurations",
            ...(opts?.timeoutMs === undefined ? {} : { timeoutMs: opts.timeoutMs })
        });
        throwIfSoapFault(res.text, res.status);
        return extractElements(res.text, "PTZConfiguration")
            .map(({ openTag, innerXml }) => {
            const token = extractAttribute(openTag, "token") ?? "";
            if (!token)
                return undefined;
            const name = extractTagText(innerXml, "Name");
            const out: PtzConfigurationSummary = { token };
            if (name)
                out.name = name;
            return out;
        })
            .filter((c): c is PtzConfigurationSummary => Boolean(c));
    }
}
