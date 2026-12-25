import { Suspense } from "react";
import { PageHeader } from "@/components/shell/app-shell";
import { AccountsManager } from "@/components/settings/accounts-manager";
import { CategoriesManager } from "@/components/settings/categories-manager";
import { ImportSettings } from "@/components/settings/import-settings";
import { NotificationsSettings } from "@/components/settings/notifications-settings";
import { DataAndAccount } from "@/components/settings/data-account";
import { RulesManager } from "@/components/settings/rules-manager";
import { Skeleton } from "@/components/ui/skeleton";
import { requireUser } from "@/lib/auth/session";
import { listAccountsWithBalance } from "@/lib/server/accounts";
import { listCategories } from "@/lib/server/categories";
import { getImportSettings } from "@/lib/server/import-settings";
import { getNotificationPrefs, listDevices, pushPublicKey } from "@/lib/server/notifications";
import { listRules } from "@/lib/server/rules";

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Réglages"
        description="Vos comptes, vos catégories, la lecture des tickets et les notifications."
      />
      <Suspense fallback={<SettingsSkeleton />}>
        <Settings />
      </Suspense>
    </>
  );
}

async function Settings() {
  const user = await requireUser();
  const [accounts, categories, importSettings, rules, notificationPrefs, devices] =
    await Promise.all([
      listAccountsWithBalance(user.id),
      listCategories(user.id),
      getImportSettings(user.id),
      listRules(user.id),
      getNotificationPrefs(user.id),
      listDevices(user.id),
    ]);
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex flex-col gap-4">
        <AccountsManager
          accounts={accounts.map((a) => ({
            id: a.id,
            name: a.name,
            type: a.type,
            institution: a.institution,
            openingBalanceCents: a.openingBalanceCents,
            balanceCents: a.balanceCents,
            movementCount: a.movementCount,
          }))}
        />
        <ImportSettings
          structurer={importSettings.structurer}
          available={importSettings.available}
        />
        <NotificationsSettings
          publicKey={pushPublicKey()}
          prefs={notificationPrefs}
          devices={devices.map((d) => ({
            id: d.id,
            device: d.device,
            createdAt: d.createdAt.toISOString(),
            lastSuccessAt: d.lastSuccessAt?.toISOString() ?? null,
          }))}
        />
        <RulesManager
          rules={rules.map((r) => ({
            id: r.id,
            matchType: r.matchType,
            pattern: r.pattern,
            merchantName: r.merchantName,
            categoryName: r.categoryName,
            active: r.active,
          }))}
        />
        <DataAndAccount />
      </div>
      <CategoriesManager
        categories={categories.map((c) => ({
          id: c.id,
          parentId: c.parentId,
          name: c.name,
          kind: c.kind,
          position: c.position,
        }))}
      />
    </div>
  );
}

function SettingsSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-5" aria-busy="true" aria-label="Chargement">
      <Skeleton className="h-64 lg:col-span-2" />
      <Skeleton className="h-96 lg:col-span-3" />
    </div>
  );
}
