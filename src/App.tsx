import { useEffect, useState } from 'react';
import { Library } from './components/Library';
import { Reader } from './components/Reader';
import { useSettings } from './lib/settings';
import { setSystemBars } from './lib/native';

function parseHash(): string | null {
  const m = location.hash.match(/^#\/book\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : null;
}

export function App() {
  const [bookId, setBookId] = useState<string | null>(parseHash);
  const { theme } = useSettings();

  useEffect(() => {
    const h = () => setBookId(parseHash());
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', theme === 'dark' ? '#16181c' : theme === 'sepia' ? '#f3ead8' : '#f7f4ee');
    setSystemBars(theme === 'dark');
  }, [theme]);

  const open = (id: string) => {
    location.hash = `#/book/${encodeURIComponent(id)}`;
  };
  const exit = () => {
    history.pushState('', document.title, location.pathname + location.search);
    setBookId(null);
  };

  return bookId ? <Reader key={bookId} bookId={bookId} onExit={exit} /> : <Library onOpen={open} />;
}
