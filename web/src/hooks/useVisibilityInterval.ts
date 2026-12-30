import { useEffect, useRef } from 'react';

/**
 * 仅在页面可见时运行的周期定时器：
 * 切到后台标签页或锁屏时立即暂停以节省电量与后端请求，
 * 切回前台时默认立即执行一次并恢复周期调度。
 */
export function useVisibilityInterval(
  callback: () => void,
  delay: number | null,
  refreshOnShow = true,
) {
  const saved = useRef(callback);
  saved.current = callback;

  useEffect(() => {
    if (delay === null || delay <= 0) return;
    let timer: number | null = null;

    const stop = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const start = () => {
      stop();
      timer = window.setInterval(() => saved.current(), delay);
    };

    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        if (refreshOnShow) saved.current();
        start();
      }
    };

    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [delay, refreshOnShow]);
}
