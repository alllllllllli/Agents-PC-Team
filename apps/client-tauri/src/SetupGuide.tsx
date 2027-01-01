import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import "./SetupGuide.css";

interface SetupGuideProps {
  endpoint: string;
  paired: boolean;
  connectionBusy: boolean;
  serviceAvailable: boolean;
  connectionError: string;
  onCheck: () => void;
  onOpenConnection: () => void;
  onOpenTeam: () => void;
  onOpenSessions: () => void;
}

const topics = [
  {
    title: "怎样启动协调服务？",
    pattern: /启动|端口|服务端|服务器|bun|13090/i,
    answer: "在服务所在的 Windows 电脑安装 Bun，在项目仓库根目录双击 start-coordination.cmd，并保持窗口打开。默认本机地址为 http://127.0.0.1:13090。窗口会显示本次启动的拥有者密钥。如果使用另一台电脑上已有的服务，请在连接设置填入它的 HTTPS 地址。",
  },
  {
    title: "怎样获取配对码？",
    pattern: /配对码|密钥|凭证|过期|invalid|expired|already used/i,
    answer: "在连接设置的「为设备生成配对码」中填入服务本次启动的拥有者密钥。每个码有效 10 分钟，只能使用一次。需要给每台设备单独生成配对码。",
  },
  {
    title: "怎样连接手机？",
    pattern: /手机|安卓|公网|异地|sakura|android|frp/i,
    answer: "用 SakuraFrp 建立公网入口后，将支持 HTTPS 的公网地址填入 Windows 的连接设置，在该地址下为手机生成新的配对码。到 Eta 的「设置 → Agents-PC Team」输入同一 HTTPS 地址、设备名称和配对码。",
  },
  {
    title: "怎样配对此设备？",
    pattern: /配对|绑定/i,
    answer: "打开连接设置，填写协调服务地址、设备名称和服务拥有者为这台设备签发的配对码，然后选择「配对设备」。",
  },
  {
    title: "怎样设置队长和执行设备？",
    pattern: /队长|成员|派活|蜂群|团队|worker|agent/i,
    answer: "在团队页创建队长，为设备 worker 单独生成配对码，并把固定成员绑定到该设备。在成员电脑上按项目快速开始运行 Codex 或 OpenCode worker。成员上线后，可以在「客服 → 处理需求」派发任务。",
  },
  {
    title: "怎样同步会话索引？",
    pattern: /会话|索引|同步|codex|opencode|workbuddy|deepseek/i,
    answer: "在 Windows 的会话索引页选择「扫描并同步本机会话」，再到另一台设备刷新共享索引。要把手机上的 Eta 会话索引发回来，在 Eta 会话索引页选择「同步 Eta 会话索引」。",
  },
];

interface Exchange { id: number; question: string; answer: string }

export function SetupGuide({ endpoint, paired, connectionBusy, serviceAvailable, connectionError,
  onCheck, onOpenConnection, onOpenTeam, onOpenSessions }: SetupGuideProps) {
  const [draft, setDraft] = useState("");
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const nextId = useRef(0);
  const transcript = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = transcript.current;
    if (element && exchanges.length) element.scrollTop = element.scrollHeight;
  }, [exchanges]);

  function addReply(question: string, answer: string) {
    const id = nextId.current++;
    setExchanges((previous) => [...previous.slice(-5), { id, question, answer }]);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!question) return;
    setDraft("");

    const topic = topics.find(({ pattern }) => pattern.test(question));
    if (topic) {
      addReply(topic.title, topic.answer);
    } else if (/检查|连接|状态|health|status/i.test(question) && endpoint.trim() && !connectionBusy) {
      addReply("检查连接", "我来检查当前的协调服务地址。结果会显示在下面。");
      onCheck();
    } else {
      addReply("配置问题", "请从下面选择一个配置主题，或打开连接设置填写服务地址、拥有者密钥和配对码。");
    }
  }

  return <section className="setup-guide conversation" aria-label="配置助手">
    <div ref={transcript} className="messages setup-transcript" role="log" aria-label="配置问答">
      <article className="chat-message">
        <span className="message-label">配置助手</span>
        <p>我可以带你连接服务、配对设备和设置团队。拥有者密钥和配对码请填在连接设置。</p>
      </article>
      {exchanges.map(({ id, question, answer }) => <div className="setup-exchange" key={id}>
        <article className="chat-message user"><span className="message-label">你</span><p>{question}</p></article>
        <article className="chat-message"><span className="message-label">配置助手</span><p>{answer}</p></article>
      </div>)}
    </div>

    <div className="setup-tools">
      <div className="setup-status">
        <p className="muted" aria-live="polite">
          {[paired ? "本机已保存配对" : "本机未配对",
            connectionBusy ? "正在检查服务…" : serviceAvailable ? "协调服务可访问" : endpoint.trim() || "请填写服务地址"].join(" · ")}
        </p>
        {connectionError && <p className="notice" role="alert">{connectionError}</p>}
      </div>
      <div className="setup-actions" role="group" aria-label="配置操作">
        <button type="button" className={paired ? "secondary" : "primary"} onClick={onOpenConnection}>打开连接设置</button>
        <button type="button" className="secondary" onClick={onCheck} disabled={connectionBusy || !endpoint.trim()}>检查连接</button>
        {paired && <>
          <button type="button" className="secondary" onClick={onOpenTeam}>打开团队</button>
          <button type="button" className="secondary" onClick={onOpenSessions}>打开会话索引</button>
        </>}
      </div>
      <div className="setup-topics" role="group" aria-label="常见配置问题">
        {topics.map(({ title, answer }) => <button key={title} type="button" className="text-button"
          onClick={() => addReply(title, answer)}>{title}</button>)}
      </div>
    </div>

    <form className="composer setup-composer" onSubmit={submit}>
      <input value={draft} onChange={(event) => setDraft(event.currentTarget.value)} maxLength={240}
        aria-label="询问配置助手" placeholder="问我怎么连接、配对或同步…" autoComplete="off" />
      <button type="submit" className="primary" disabled={!draft.trim()}>发送</button>
    </form>
  </section>;
}
