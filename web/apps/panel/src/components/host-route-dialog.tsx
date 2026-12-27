import { useTranslation } from 'react-i18next';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@shared/components/ui/alert-dialog';

export function HostRouteDialog({ names, close, apply }: { names: string[]; close: () => void; apply: () => void }) {
  const { t } = useTranslation();
  return (
    <AlertDialog open onOpenChange={open => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('node.host.routesTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('node.host.routesImpact')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className='max-h-48 overflow-y-auto font-mono text-compact wrap-anywhere'>
          {names.map(name => <li key={name}>{name}</li>)}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => {
            close();
            apply();
          }}>
            {t('network.edit.save')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
