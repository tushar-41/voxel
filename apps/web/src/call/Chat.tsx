import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, ErrorText } from '../ui';
import type { Message } from './useCall';

type Props = { messages: Message[]; onSend: (text: string) => Promise<void>; onClose: () => void };

export function Chat({ messages, onSend, onClose }: Props) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);

  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [messages]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSend(message);
      setText('');
    } catch {
      setError('Your message was not sent. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="chat" aria-labelledby="chat-title" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <header>
        <h2 id="chat-title">Messages</h2>
        <Button className="icon-only" icon="close" aria-label="Close messages" onClick={onClose} />
      </header>
      <ol ref={list} role="log" aria-label="Messages in this call" tabIndex={0}>
        {messages.length === 0 && <li className="muted">Messages are only kept until the call ends.</li>}
        {messages.map((message) => (
          <li key={message.id} className={message.mine ? 'mine' : undefined}>
            <strong>{message.from}</strong>
            <span>{message.text}</span>
          </li>
        ))}
      </ol>
      <ErrorText>{error}</ErrorText>
      <form onSubmit={submit}>
        <label className="field">
          Message
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} autoComplete="off" autoFocus />
        </label>
        <Button type="submit" variant="primary" className="icon-only" icon="send" aria-label="Send" busy={busy} />
      </form>
    </aside>
  );
}
