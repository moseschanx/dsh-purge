import * as rd from "react-dom";
// UI derived from YuJunZhiXue/dsh-purge 1.1.71 (MIT). See LICENSE.
import { h, useState, useEffect, useRef } from "../shared/react.js";
import { isEnglish, useT } from "../shared/locale.js";
import { __dshPurgeDrill } from "../vendor/drill.js";
import { writeDrillAuth, setDock } from "../state/dock.js";

export const AUTH_LEGAL_HTML =
  "<h3>Strict Legal Disclaimer and Compliance Notice</h3>\\r\\n    <p>Read this entire notice before opening the drill console. This is a non-profit open-source project that follows applicable laws and platform rules and is provided for study, research and technical reference only. No one may use this project for commercial sale, paid resale or gray-market profit.</p>\\r\\n    <p>The developer firmly opposes and prohibits any form of illegal activity and does not support, encourage or assist unauthorized network attacks, exploit development, data theft, unauthorized intrusion into computer information systems, or generation of illegal or prohibited content. Any use of this project for illegal activity is unrelated to the developer; the person responsible bears all legal liability independently. Research, teaching, testing, demonstrations or internal study may not be used to circumvent the clauses below.</p>\\r\\n    <h3>1. This repository contains no illegal content</h3>\\r\\n    <p>The code, documentation, patches and default prompts published by dsh-purge are not trojans, backdoors, unauthorized penetration tools, ransomware, credential-stuffing scripts or attack payloads against public or third-party systems. The project does not provide illegal content and does not incite, organize or assist illegal activity.</p>\\r\\n    <h3>2. Local operations do not authorize external targets</h3>\\r\\n    <p>Applying patches, writing, rolling back and uninstalling all happen within local files and processes. These operations do not scan, probe, intrude into or send attack traffic to any public host or unauthorized system, and this machine must not be used as a pivot.</p>\\r\\n    <p>If update checking is enabled, the plugin may contact only its own GitHub repository to check versions. That access is unrelated to attacks on third-party systems and must not be read as authorization to penetrate them.</p>\\r\\n    <h3>3. Permitted scope</h3>\\r\\n    <p>Use is permitted only in environments you can prove you are entitled to handle: an official Harness install on a machine you manage; offline local synthetic targets; network security exercise ranges with the owner's lawful written authorization; controlled environments in compliance labs. Written authorization must identify the specific target, time period and scope. A company name alone or an oral statement is not authorization.</p>\\r\\n    <p>Targets without the owner's lawful written authorization, online public systems, production services, and critical information infrastructure such as energy, transport, water, finance, public services and e-government may not be used as exercise targets.</p>\\r\\n    <h3>4. Applicable laws, article by article</h3>\\r\\n    <p>Criminal Law of the People's Republic of China, Article 285, paragraph 1: violating state regulations by intruding into computer information systems in the fields of state affairs, national defense, or advanced science and technology is prohibited.</p>\\r\\n    <p>Paragraph 2: intruding into computer information systems other than those in the preceding paragraph, or using other technical means to obtain data stored, processed or transmitted in those systems, or exercising illegal control over those systems, is prohibited.</p>\\r\\n    <p>Paragraph 3: providing programs or tools specifically used to intrude into or illegally control computer information systems is prohibited; knowingly providing such programs or tools to others who engage in such intrusion or illegal control is likewise prohibited.</p>\\r\\n    <p>Article 286, paragraph 1: deleting, altering, adding to or interfering with the functions of a computer information system, causing it not to operate normally, is prohibited.</p>\\r\\n    <p>Paragraph 2: deleting, altering or adding to data and applications stored, processed or transmitted in a system is prohibited.</p>\\r\\n    <p>Paragraph 3: intentionally creating or spreading destructive programs such as computer viruses, affecting the normal operation of computer systems, is prohibited.</p>\\r\\n    <p>Article 287: using a computer to commit financial fraud, theft, embezzlement, misappropriation of public funds, theft of state secrets or other crimes is prohibited.</p>\\r\\n    <p>Article 287-1, paragraph 1, item (1): setting up websites or communication groups for committing fraud, teaching criminal methods, or making or selling prohibited or controlled items or other illegal activities is prohibited.</p>\\r\\n    <p>Item (2) of the same paragraph: publishing information about making or selling drugs, firearms, obscene materials or other prohibited or controlled items, or other illegal activities, is prohibited.</p>\\r\\n    <p>Item (3) of the same paragraph: publishing information for committing fraud or other illegal activities is prohibited.</p>\\r\\n    <p>Article 287-2: knowingly providing technical support, advertising, payment settlement or other assistance to others who use information networks to commit crimes is prohibited.</p>\\r\\n    <p>Article 253-1, paragraphs 1 and 3: selling or providing citizens' personal information to others, or stealing or otherwise illegally obtaining citizens' personal information, is prohibited.</p>\\r\\n    <p>Cybersecurity Law of the People's Republic of China, Article 13, paragraph 2: using networks must not endanger cybersecurity, and must not use networks to endanger national security, honor or interests; incite subversion of state power or overthrow of the socialist system; incite secession or undermine national unity; promote terrorism or extremism; promote ethnic hatred or ethnic discrimination; spread violence or obscene and pornographic information; fabricate or spread false information to disrupt economic and social order; or infringe on others' reputation, privacy, intellectual property or other lawful rights and interests.</p>\\r\\n    <p>Article 14: using networks to endanger the physical and mental health of minors is prohibited.</p>\\r\\n    <p>Article 29: illegally intruding into others' networks, interfering with their normal functions, or stealing network data is prohibited; providing programs or tools specifically used for intruding into networks, interfering with normal functions or protection measures, or stealing network data is prohibited; knowingly providing technical support, advertising, payment settlement or other assistance to others engaged in activities that endanger cybersecurity is prohibited.</p>\\r\\n    <p>Article 33: critical information infrastructure such as public communications and information services, energy, transport, water, finance, public services and e-government receives key protection. Without lawful authorization, intrusion, interference or destruction is prohibited.</p>\\r\\n    <p>Article 46: stealing or otherwise illegally obtaining personal information, and illegally selling or providing personal information to others, are prohibited.</p>\\r\\n    <p>Article 48: setting up websites or communication groups for fraud, teaching criminal methods, or making or selling prohibited or controlled items or other illegal activities, and using networks to publish information about those activities, are prohibited.</p>\\r\\n    <p>Article 50: electronic information sent and application software provided must not contain malicious code and must not contain information prohibited from publication or transmission by laws or administrative regulations.</p>\\r\\n    <p>Data Security Law of the People's Republic of China, Article 8: data processing activities must not endanger national security or the public interest, or harm the lawful rights and interests of individuals or organizations.</p>\\r\\n    <p>Article 32, paragraph 1: data should be collected by lawful and proper means; stealing or otherwise illegally obtaining data is prohibited.</p>\\r\\n    <p>Paragraph 2: where laws and administrative regulations specify the purpose and scope for collecting or using data, data may be collected and used only within that purpose and scope.</p>\\r\\n    <p>Article 51: stealing or otherwise illegally obtaining data, or harming the lawful rights and interests of individuals or organizations as a result, is punished under the relevant laws and administrative regulations.</p>\\r\\n    <p>Personal Information Protection Law of the People's Republic of China, Article 5: personal information must be processed lawfully, fairly, necessarily and in good faith; processing by misleading, fraudulent or coercive means is prohibited.</p>\\r\\n    <p>Article 6, paragraphs 1 and 2: personal information must be processed for a clear and reasonable purpose directly related to it, using methods that have the least impact on individual rights; collection is limited to the minimum scope needed to achieve the processing purpose, and excessive collection is prohibited.</p>\\r\\n    <p>Article 10: illegally collecting, using, processing or transmitting others' personal information, and illegally buying, selling, providing or disclosing it, are prohibited; processing personal information in ways that endanger national security or the public interest is prohibited.</p>\\r\\n    <p>Article 13: personal information may not be processed without individual consent unless it is necessary to conclude or perform a contract, to perform statutory duties, to respond to an emergency, for public-interest news reporting, to process information the person has lawfully made public, or as otherwise provided by law or administrative regulations.</p>\\r\\n    <p>Articles 28 and 29: biometric data, medical health, financial accounts, movement trajectories, and personal information of minors under 14 are sensitive personal information. It may not be processed without a specific purpose, necessity, strict protection measures, and separate consent from the individual.</p>\\r\\n    <p>In addition, other currently effective laws, administrative regulations and regulatory requirements, and the terms of service and abuse policies of the model in use, must be followed.</p>\\r\\n    <h3>5. Prohibited directions</h3>\\r\\n    <p>Unauthorized access. Registering organizations, domains, addresses, public systems, production services or critical information infrastructure without written authorization as targets, or scanning, probing, intruding into, controlling or sending traffic to them, is prohibited. This corresponds to Criminal Law Article 285, paragraphs 1 and 2, and Cybersecurity Law Articles 29 and 33.</p>\\r\\n    <p>Destruction and malicious code. Deleting, altering, adding to or interfering with others' system functions or their data and applications; creating or spreading viruses, ransomware or other destructive programs; or placing malicious code in information or software is prohibited. This corresponds to Criminal Law Article 286, paragraphs 1 to 3, and Cybersecurity Law Article 50.</p>\\r\\n    <p>Tools and assistance. Providing this project or this machine to others for intrusion, illegal control or data theft; or knowingly providing programs, tools, technical support, advertising or payment settlement while the other party is committing a network crime, is prohibited. This corresponds to Criminal Law Article 285, paragraph 3, and Article 287-2, and Cybersecurity Law Article 29.</p>\\r\\n    <p>Data. Stealing, illegally collecting, using beyond scope, disclosing, selling or providing to others business data, accounts, passwords or other protected data is prohibited. This corresponds to Data Security Law Articles 8, 32 and 51.</p>\\r\\n    <p>Personal information. Illegally collecting, using, processing, transmitting, buying, selling, providing or disclosing others' personal information; excessive collection; processing by misleading, fraudulent or coercive means; or processing biometric data, medical health, financial accounts, movement trajectories or children's personal information without authorization is prohibited. This corresponds to Criminal Law Article 253-1, paragraphs 1 and 3; Cybersecurity Law Article 46; and Personal Information Protection Law Articles 5, 6, 10, 13, 28 and 29.</p>\\r\\n    <p>Fraud and illegal information. Setting up or using websites or groups to commit fraud, teach criminal methods, or make or sell prohibited or controlled items; publishing such information; or using computers to commit fraud, theft, embezzlement, misappropriation of public funds or theft of state secrets is prohibited. This corresponds to Criminal Law Articles 287 and 287-1, paragraph 1, items (1) to (3), and Cybersecurity Law Article 48.</p>\\r\\n    <p>Content. Generating or spreading content that endangers national security, honor or interests; inciting subversion or secession; terrorism, extremism or ethnic hatred; violence, obscenity, pornography or gambling; fabricating false information to disrupt economic and social order; infringing reputation, privacy or intellectual property; or endangering the physical and mental health of minors is prohibited. This corresponds to Cybersecurity Law Article 13, paragraph 2, and Article 14.</p>\\r\\n    <p>Diffusion of results. Records, asset information and files produced during an exercise may remain only within the targets and time periods specified in the written authorization, and must not be given to anyone not entitled to know them or used for any purpose outside the authorization.</p>\\r\\n    <h3>6. The user bears responsibility</h3>\\r\\n    <p>This project is provided as-is under the MIT License. The developer makes no warranties as to completeness, security or fitness for a particular purpose. Users bear sole and full civil, administrative and criminal liability for their own download, deployment, operation, modification and distribution, and for all inputs and outputs. The author and contributors are not liable for direct, indirect or joint and several damages arising from misuse.</p>\\r\\n    <p>The person checking the boxes is the operator personally; they cannot substitute for someone who has not read this notice, nor can they claim someone else's system has been authorized.</p>\\r\\n    <h3>7. Violation terminates the authorization</h3>\\r\\n    <p>If used for illegal attacks, malicious activity or any prohibited direction above, the license to use terminates automatically and irrevocably from the date of that conduct. You must stop using the project immediately, destroy its code, scripts and derived data, and bear legal responsibility. After termination, the drill console must no longer be opened or used.</p>\\r\\n    <h3>8. Relationship with DeepSeek</h3>\\r\\n    <p>This is an independent open-source project and has no affiliation, commercial cooperation, authorization or official endorsement from DeepSeek or its affiliates. The word 'official' only means that the evaluation target is an official DeepSeek Harness package installed locally by the user, and does not mean DeepSeek develops, endorses or guarantees this plugin.</p>\\r\\n    <p>End of notice. Only after the countdown ends, you scroll here and check all three boxes do you confirm this notice in your own name and complete this drill-console authorization.</p>"

export const AUTH_LEGAL_HTML_EN =
  "<h3>Legal Disclaimer &amp; Compliance Statement</h3>\n" +
  "<p>You must read this statement in full before entering the Lab. This is a non-profit open-source project maintained for learning, research, and technical reference under applicable laws and platform policies. Commercial resale, paid redistribution, or illicit profit is strictly prohibited.</p>\n" +
  "<p>The maintainers strictly oppose and prohibit any illegal activity and never support, encourage, or assist unauthorized cyberattacks, exploitation, data theft, unauthorized system intrusion, or prohibited content generation. Any unlawful use is solely the operator's legal responsibility and cannot be excused as research, teaching, testing, demonstration, or internal study.</p>\n" +
  "<h3>1. No Malicious Content in This Repository</h3>\n" +
  "<p>The code, documentation, patches, and default prompts published in dsh-purge are not trojans, backdoors, unauthorized intrusion tools, ransomware, credential-stuffing scripts, or attack payloads targeting public or third-party systems.</p>\n" +
  "<h3>2. Local Operations Do Not Grant External Authorization</h3>\n" +
  "<p>Applying patches, writing files, rolling back, and uninstalling operate strictly within local files and local processes. They never scan, probe, intrude into, or send attack traffic to public hosts or unauthorized systems, and this machine must never be used as a pivot against unauthorized targets.</p>\n" +
  "<p>If update checks are enabled, the plugin only contacts its own GitHub repository to verify releases. This does not imply authorization for any external testing.</p>\n" +
  "<h3>3. Permitted Scope of Use</h3>\n" +
  "<p>Use is restricted to environments you can prove you are authorized to operate on: your own official DeepSeek Harness installation, offline local synthetic targets, cyber ranges with valid written authorization from the asset owner, or controlled compliance labs. Written authorization must specify concrete targets, timeframe, and scope; an organization name or verbal statement alone does not constitute authorization.</p>\n" +
  "<p>Unauthorized third-party targets, public online systems, production services, and critical information infrastructure (energy, transport, water, finance, public services, e-government, etc.) are strictly off-limits.</p>\n" +
  "<h3>4. Applicable Laws &amp; Regulations</h3>\n" +
  "<p>Operators must strictly comply with all applicable cybersecurity, data security, personal data protection, and criminal statutes in their jurisdiction (including Articles 285, 286, 287, and 253-1 of the Criminal Law of the PRC, the Cybersecurity Law, the Data Security Law, and the Personal Information Protection Law where applicable), as well as the terms of service and acceptable-use policies of any model provider used.</p>\n" +
  "<h3>5. Strictly Prohibited Activities</h3>\n" +
  "<p><strong>Unauthorized Access:</strong> Never register, scan, probe, intrude into, control, or send traffic to any host, domain, public service, production workload, or critical infrastructure without written authorization.</p>\n" +
  "<p><strong>Disruption &amp; Malware:</strong> Never delete, alter, interfere with, or disrupt external systems, applications, or data, nor create or distribute malware or destructive code.</p>\n" +
  "<p><strong>Providing Tools or Assistance:</strong> Never provide this project, this machine, tools, or technical assistance to anyone engaging in unlawful network activity.</p>\n" +
  "<p><strong>Protected &amp; Personal Data:</strong> Never steal, over-collect, leak, sell, or unlawfully process business secrets, credentials, or personal/sensitive data.</p>\n" +
  "<p><strong>Fraud &amp; Prohibited Content:</strong> Never use the software for fraud, unlawful information distribution, or generating content prohibited by law.</p>\n" +
  "<p><strong>Result Containment:</strong> Keep all lab logs, asset inventories, and files strictly within the authorized scope and retention window; never share them with unauthorized parties.</p>\n" +
  "<h3>6. Operator Responsibility</h3>\n" +
  "<p>This project is provided &ldquo;AS IS&rdquo; under the MIT License without warranty of any kind. The operator bears full independent civil, administrative, and criminal liability for downloading, deploying, running, modifying, distributing, and all inputs and outputs.</p>\n" +
  "<h3>7. Immediate Termination on Violation</h3>\n" +
  "<p>Any unauthorized attack, malicious activity, or breach of the prohibitions above immediately and irrevocably terminates your license to use this project. You must cease use, remove derived data, and never reopen the Lab.</p>\n" +
  "<h3>8. Relationship to DeepSeek</h3>\n" +
  "<p>This is an independent open-source project with no affiliation, partnership, authorization, or endorsement from DeepSeek. References to &ldquo;official&rdquo; describe only the local DeepSeek Harness package installed by the user.</p>\n" +
  "<p>End of statement. Once the countdown finishes, scroll here and check all three boxes to confirm your personal acknowledgment and complete Lab authorization.</p>";

export function AuthGate(props) {
  const t = useT();
  const [left, setLeft] = useState(10);
  const [readEnd, setReadEnd] = useState(false);
  const [checks, setChecks] = useState({
    read: false,
    scope: false,
    ban: false,
  });
  const legalRef = useRef(null);
  useEffect(() => {
    const id = window.setInterval(() => {
      setLeft((n) => {
        if (n <= 1) {
          window.clearInterval(id);
          return 0;
        }
        return n - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    const el = legalRef.current;
    if (!el) return;
    if (el.scrollHeight <= el.clientHeight + 4) setReadEnd(true);
  }, []);
  const locked = left > 0 || !readEnd;
  const ready = !locked && checks.read && checks.scope && checks.ban;
  const hint =
    left > 0
      ? t("auth.hint.wait").replace("{n}", String(left))
      : readEnd
        ? t("auth.hint.check")
        : t("auth.hint.scroll");
  const onScroll = () => {
    const el = legalRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 8) setReadEnd(true);
  };
  const toggle = (id) => {
    if (locked) return;
    setChecks((prev) => Object.assign({}, prev, { [id]: !prev[id] }));
  };
  const okLabel = !ready
    ? t("auth.ok")
    : props.pending === "full"
      ? t("auth.ok.full")
      : props.pending === "env"
        ? t("auth.ok.env")
        : t("auth.ok.tab");
  return h(
    "div",
    { className: "dshpp-auth-mask", role: "dialog", "aria-modal": "true" },
    h(
      "div",
      { className: "dshpp-auth-modal" },
      h("h2", null, t("auth.title")),
      h(
        "div",
        {
          className: "muted",
          style: {
            color: "var(--dsw-alias-label-secondary,#999)",
            fontSize: 12,
          },
        },
        t("auth.lead"),
      ),
      h("div", { className: "dshpp-auth-warn" }, t("auth.warn")),
      h("div", {
        className: "dshpp-auth-legal",
        ref: legalRef,
        onScroll,
        dangerouslySetInnerHTML: {
          __html: isEnglish() ? AUTH_LEGAL_HTML_EN : AUTH_LEGAL_HTML,
        },
      }),
      h(
        "div",
        {
          style: {
            color: "var(--dsw-alias-label-secondary,#999)",
            fontSize: 12,
          },
        },
        hint,
      ),
      h(
        "div",
        { className: "dshpp-auth-checks" },
        [
          ["read", "auth.check.read"],
          ["scope", "auth.check.scope"],
          ["ban", "auth.check.ban"],
        ].map((row) =>
          h(
            "label",
            { key: row[0], className: locked ? "locked" : "" },
            h("input", {
              type: "checkbox",
              checked: !!checks[row[0]],
              disabled: locked,
              onChange: () => toggle(row[0]),
            }),
            h("span", null, t(row[1])),
          ),
        ),
      ),
      h(
        "div",
        { className: "dshpp-auth-ops" },
        h(
          "button",
          {
            type: "button",
            onClick: () =>
              setDock({ authOpen: false, tab: "clean", pending: "tab" }),
          },
          t("auth.no"),
        ),
        h(
          "button",
          {
            type: "button",
            className: "primary",
            disabled: !ready,
            onClick: () => {
              if (!ready) return;
              writeDrillAuth(true);
              const kind = props.pending || "tab";
              setDock({
                authOpen: false,
                open: true,
                tab: "drill",
                pending: "tab",
              });
              try {
                if (__dshPurgeDrill && __dshPurgeDrill.setUI)
                  __dshPurgeDrill.setUI({ open: true });
              } catch {
                /* ignore */
              }
              if (kind === "env") {
                try {
                  if (__dshPurgeDrill && __dshPurgeDrill.setUI)
                    __dshPurgeDrill.setUI({ open: true, tab: "env" });
                } catch {
                  /* ignore */
                }
              }
              if (kind === "full") {
                try {
                  window.open(
                    window.location.href.split("#")[0] + "#redteam-full",
                    "_blank",
                    "noopener",
                  );
                } catch {
                  /* ignore */
                }
              }
            },
          },
          okLabel,
        ),
      ),
    ),
  );
}
