import { useTranslation } from 'react-i18next';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@shared/components/ui/alert-dialog';

export interface HostRouteConfirmation {
  names: string[];
  apply: () => void;
  deletion?: { title: string; description: string };
}

export function HostRouteDialog({ names, close, apply, deletion }: HostRouteConfirmation & { close: () => void }) {
  const { t } = useTranslation();
  return (
    <AlertDialog open onOpenChange={open => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className='wrap-anywhere'>{deletion?.title ?? t('node.host.routesTitle')}</AlertDialogTitle>
          <AlertDialogDescription>
            {deletion?.description}
            {names.length > 0 && <span className='block'>{t('node.host.routesImpact')}</span>}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {names.length > 0 && (
          <ul className='max-h-48 overflow-y-auto font-mono text-compact wrap-anywhere'>
            {names.map(name => <li key={name}>{name}</li>)}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              close();
              apply();
            }}
            variant={deletion ? 'destructive' : 'default'}
          >
            {t(deletion ? 'common.delete' : 'network.edit.save')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
