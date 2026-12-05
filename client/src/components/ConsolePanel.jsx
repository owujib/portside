import React, { useEffect, useRef, useState } from 'react';
import { useStore, LS } from '../store.js';
import { IconButton, Select, fmtMs, statusClass } from './ui.jsx';

export default function ConsolePanel() {
  const logs = useStore((s) => s.consoleLogs);
  const clear = useStore((s) => s.clearConsole);
  const toggle = useStore((s) => s.toggleConsole);
  const [level, setLevel] = useState('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState({});
  const [height, setHeightRaw] = useState(() => LS.get('consoleHeight', 240));
  const setHeight = (h) => (setHeightRaw(h), LS.set('consoleHeight', h));
  const end = useRef(null);
  const shown = logs.filter((l) => (level === 'all' || (level === 'net' ? l.level === 'net' : l.level === level)) && (!q || l.message.toLowerCase().includes(q.toLowerCase())));
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [logs.length]);

  const onDrag = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const move = (ev) => setHeight(Math.max(100, Math.min(window.innerHeight - 200, startH - (ev.clientY - startY))));
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };

  return (
    <div className="console" style={{ height }}>
      <div className="splitter splitter-row" onMouseDown={onDrag} />
      <div className="console-head">
        <b>Console</b>
        <Select
          value={level}
          onChange={setLevel}
          options={[
            { value: 'all', label: 'All logs' },
            { value: 'net', label: 'Network' },
            { value: 'log', label: 'Log' },
            { value: 'info', label: 'Info' },
            { value: 'warn', label: 'Warning' },
            { value: 'error', label: 'Error' },
          ]}
        />
        <input className="input small" placeholder="Search messages" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="spacer" />
        <IconButton icon="trash" title="Clear" onClick={clear} />
        <IconButton icon="x" title="Close console" onClick={() => toggle(false)} />
      </div>
      <div className="console-body">
        {shown.length === 0 && <div className="hint pad">Network requests and console.log() output from scripts appear here.</div>}
        {shown.map((l, i) => (
          <div key={i} className={`console-row lvl-${l.level}`}>
            <div className="console-line" onClick={() => l.result && setOpen({ ...open, [i]: !open[i] })}>
              <span className="console-time">{new Date(l.ts).toLocaleTimeString()}</span>
              {l.result && <span className="chev">{open[i] ? '▾' : '▸'}</span>}
              <span className="console-msg">{l.message}</span>
              {l.result?.response && (
                <span className={'status small ' + statusClass(l.result.response.status)}>
                  {l.result.response.status} · {fmtMs(l.result.response.time)}
                </span>
              )}
            </div>
            {open[i] && l.result && (
              <div className="console-detail">
                <div className="section-title">Request Headers</div>
                <pre>{(l.result.request?.headers || []).map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>
                {l.result.request?.body && (
                  <>
                    <div className="section-title">Request Body</div>
                    <pre>{l.result.request.body}</pre>
                  </>
                )}
                {l.result.response && (
                  <>
                    <div className="section-title">Response Headers</div>
                    <pre>{l.result.response.headers.map(([k, v]) => `${k}: ${v}`).join('\n')}</pre>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>
    </div>
  );
}
