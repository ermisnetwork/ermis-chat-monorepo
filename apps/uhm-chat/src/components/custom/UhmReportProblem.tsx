import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UhmModal } from '@/components/custom/UhmModal';
import { Button } from '@/components/ui/button';
import { downloadSupportReport, recordSupportUI } from '@/utils/supportDiagnostics';

export function UhmReportProblem({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (open) recordSupportUI('report_opened');
  }, [open]);

  const download = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await downloadSupportReport();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <UhmModal
      isOpen={open}
      onClose={onClose}
      title={t('support.report')}
      footer={<Button disabled={busy} onClick={download}>{t('support.download')}</Button>}
    >
      <p className="text-sm">{t('support.instructions')}</p>
      {failed && <p role="alert" className="mt-3 text-sm text-red-500">{t('support.unavailable')}</p>}
    </UhmModal>
  );
}
