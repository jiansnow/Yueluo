import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../store/useAppStore';

/** 加密 PDF 的密码框：只在后端返回 needs_password 时弹一次 */
export default function PasswordDialog() {
  const request = useAppStore((s) => s.passwordRequest);
  const runImport = useAppStore((s) => s.runImport);
  const clear = useAppStore((s) => s.clearPasswordRequest);
  const toast = useAppStore((s) => s.toast);

  const [password, setPassword] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (request) {
      setPassword('');
      inputRef.current?.focus();
    }
  }, [request]);

  if (!request) return null;

  const submit = async () => {
    const paths = request.paths;
    clear();
    await runImport(paths, password);
  };

  return (
    <div className="overlay" onClick={clear}>
      <div className="modal modal--small" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>文档已加密</h2>
          <button className="icon-btn" onClick={clear} title="取消">
            ✕
          </button>
        </header>
        <div className="modal-body">
          <p className="hint">
            {request.paths.length} 份 PDF 需要打开密码。密码只保存在本机阅读库（
            <code>.smap_work/workspace.sqlite</code>），不会写日志、不外传。
          </p>
          {toast?.kind === 'error' && <p className="hint hint--error">{toast.text}</p>}
          <label className="field">
            <span>打开密码</span>
            <input
              ref={inputRef}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
              }}
            />
          </label>
          <div className="modal-actions">
            <button className="btn" onClick={clear}>
              取消
            </button>
            <button className="btn btn--primary" onClick={() => void submit()}>
              解密并导入
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
