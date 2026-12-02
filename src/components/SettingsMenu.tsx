import { useEffect, useRef } from 'react';
import { BOARD_THEMES, setSettings, useSettings, type Settings } from '../lib/settings';
import { IconMinus, IconPlus } from './Icons';

export function SettingsMenu({ format, onClose }: { format: 'pdf' | 'epub'; onClose: () => void }) {
  const s = useSettings();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as HTMLElement).closest('[data-settings-toggle]')) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const themes: { id: Settings['theme']; label: string }[] = [
    { id: 'light', label: 'Light' },
    { id: 'sepia', label: 'Sepia' },
    { id: 'dark', label: 'Dark' },
  ];

  return (
    <div className="popover settings" ref={ref} role="dialog" aria-label="Reading settings">
      <div className="pop-section">
        <span className="pop-label">Theme</span>
        <div className="theme-row">
          {themes.map((t) => (
            <button key={t.id} className={`theme-swatch ${t.id} ${s.theme === t.id ? 'on' : ''}`} onClick={() => setSettings({ theme: t.id })}>
              <span className="swatch-dot">Aa</span>
              {t.label}
            </button>
          ))}
        </div>
        {format === 'pdf' && s.theme === 'dark' && (
          <label className="toggle-row">
            <input type="checkbox" checked={s.darkPages} onChange={(e) => setSettings({ darkPages: e.target.checked })} />
            Dark PDF pages too
          </label>
        )}
      </div>

      {format === 'epub' && (
        <div className="pop-section">
          <span className="pop-label">Text</span>
          <div className="stepper-row">
            <span>Size</span>
            <div className="stepper">
              <button onClick={() => setSettings({ fontSize: Math.max(14, s.fontSize - 1) })} aria-label="Smaller text">
                <IconMinus size={14} />
              </button>
              <span>{s.fontSize}</span>
              <button onClick={() => setSettings({ fontSize: Math.min(30, s.fontSize + 1) })} aria-label="Larger text">
                <IconPlus size={14} />
              </button>
            </div>
          </div>
          <div className="stepper-row">
            <span>Spacing</span>
            <div className="segmented sm">
              {[1.45, 1.65, 1.85].map((lh, i) => (
                <button key={lh} className={s.lineHeight === lh ? 'on' : ''} onClick={() => setSettings({ lineHeight: lh })}>
                  {['Tight', 'Normal', 'Airy'][i]}
                </button>
              ))}
            </div>
          </div>
          <div className="stepper-row">
            <span>Font</span>
            <div className="segmented sm">
              <button className={s.fontFamily === 'serif' ? 'on' : ''} onClick={() => setSettings({ fontFamily: 'serif' })} style={{ fontFamily: 'var(--font-read)' }}>
                Serif
              </button>
              <button className={s.fontFamily === 'sans' ? 'on' : ''} onClick={() => setSettings({ fontFamily: 'sans' })}>
                Sans
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="pop-section">
        <span className="pop-label">Board</span>
        <div className="board-themes">
          {(Object.keys(BOARD_THEMES) as Settings['boardTheme'][]).map((k) => (
            <button key={k} className={`bt ${s.boardTheme === k ? 'on' : ''}`} onClick={() => setSettings({ boardTheme: k })} title={BOARD_THEMES[k].label}>
              <span style={{ background: `linear-gradient(135deg, ${BOARD_THEMES[k].light} 50%, ${BOARD_THEMES[k].dark} 50%)` }} />
              {BOARD_THEMES[k].label}
            </button>
          ))}
        </div>
        <label className="toggle-row">
          <input type="checkbox" checked={s.coordinates} onChange={(e) => setSettings({ coordinates: e.target.checked })} />
          Show coordinates
        </label>
        <label className="toggle-row">
          <input type="checkbox" checked={s.engineArrows} onChange={(e) => setSettings({ engineArrows: e.target.checked })} />
          Engine arrows
        </label>
        <label className="toggle-row">
          <input type="checkbox" checked={s.autoScroll} onChange={(e) => setSettings({ autoScroll: e.target.checked })} />
          Follow moves in the text
        </label>
        <div className="stepper-row">
          <span>Engine depth</span>
          <div className="segmented sm">
            {[16, 22, 30].map((d, i) => (
              <button key={d} className={s.engineDepth === d ? 'on' : ''} onClick={() => setSettings({ engineDepth: d })}>
                {['Quick', 'Normal', 'Deep'][i]}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="pop-section shortcuts">
        <span className="pop-label">Keyboard</span>
        <dl>
          <dt>
            <kbd>←</kbd> <kbd>→</kbd>
          </dt>
          <dd>Step through moves</dd>
          <dt>
            <kbd>N</kbd> <kbd>P</kbd>
          </dt>
          <dd>Next / previous diagram</dd>
          <dt>
            <kbd>E</kbd>
          </dt>
          <dd>Engine on/off</dd>
          <dt>
            <kbd>F</kbd>
          </dt>
          <dd>Flip board</dd>
          <dt>
            <kbd>B</kbd>
          </dt>
          <dd>Show / hide board</dd>
        </dl>
      </div>
    </div>
  );
}
