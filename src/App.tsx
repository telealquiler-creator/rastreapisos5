import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link2, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import {
  APP_VERSION,
  AppView,
  AuthSessionUser,
  FilterState,
  PropertyListing,
  SyncConfig,
  USER_PLAN_LABELS,
  USER_ROLE_LABELS,
  UserAccountData,
  UserListingCategory,
  UserProfile,
} from './types';
import { PROPERTY_LISTINGS } from './data/listings';
import {
  buildListingFingerprint,
  mergeSyncedListings,
  normalizePhoneDigits,
  parseRastreaPisosCsv,
} from './lib/csvParser';
import {
  DEFAULT_SYNC_CONFIG,
  loadCachedSyncedListings,
  loadSyncConfig,
  saveCachedSyncedListings,
  saveSyncConfig,
  syncListingsFromUrl,
} from './lib/sync';
import {
  PaymentMethod,
  createPendingInvoice,
  markInvoicePaid,
} from './lib/billing';
import {
  clearAccessToken,
  clearLocalSession,
  emailSignIn,
  emailSignUp,
  googleSignIn,
  initAuth,
  loadLocalSession,
  logout,
  reconnectGoogleDrive,
  resetGoogleSignInState,
  translateAuthError,
} from './lib/auth';
import {
  DEFAULT_FILTERS,
  loadUserAccountData,
  saveUserAccountData,
} from './lib/storage';
import {
  getAvailablePublicationDates,
  isPublishedToday,
  matchesPublicationDateRange,
  normalizeSpanishDate,
  parseSpanishDateKey,
} from './lib/dateFilter';
import {
  calculateAveragePrice,
  formatRastreaReference,
  matchesPhoneQuery,
  matchesReferenceQuery,
  shouldShowListingByStatus,
} from './lib/listingFilters';
import { assignListingSketches } from './lib/listingSketches';
import { AuthModal, AuthModalMode } from './components/AuthModal';
import { Header } from './components/Header';
import {
  FilterFacetCounts,
  FilterSidebar,
} from './components/FilterSidebar';
import { ListingCard } from './components/ListingCard';
import { ContactModal } from './components/ContactModal';
import { WhatsAppModal } from './components/WhatsAppModal';
import { AccountViews } from './components/AccountViews';
import { BillingCheckoutDetails, InvoiceModal } from './components/InvoiceModal';
import { UpgradeModal, UpgradeModalReason } from './components/UpgradeModal';
import { ConfirmModal } from './components/ConfirmModal';

const PROMO_PREMIUM_PRICE = 10;
const PROMO_PREMIUM_CONCEPT =
  'Promoción Plan Premium RastreaPisos (30 días naturales, pago único sin renovación automática)';

type SortOption = 'recent' | 'price-asc' | 'price-desc';

interface ToastState {
  message: string;
  actionLabel?: string;
  actionView?: AppView;
}

const CATEGORY_TO_META: Record<
  UserListingCategory,
  { view: AppView; label: string; confirmTitle: string; isAlwaysHidden?: boolean }
> = {
  contacted: {
    view: 'contactados',
    label: 'Contactados',
    confirmTitle: '¿Marcar como contactado?',
  },
  discarded: {
    view: 'descartados',
    label: 'Descartados',
    confirmTitle: '¿Descartar este anuncio?',
  },
  unavailable: {
    view: 'no-disponibles',
    label: 'No disponibles',
    confirmTitle: '¿Marcar como no disponible?',
  },
  rented: {
    view: 'alquilados',
    label: 'Alquilados',
    confirmTitle: '¿Marcar como alquilado?',
    isAlwaysHidden: true,
  },
};

const EMPTY_LISTS = {
  favorites: [] as string[],
  contacted: [] as string[],
  discarded: [] as string[],
  unavailable: [] as string[],
  rented: [] as string[],
  contactedAt: {} as Record<string, string>,
  notes: {} as Record<string, string>,
  whatsappMessages: {} as Record<string, string>,
  whatsappSentAt: {} as Record<string, string>,
};

export default function App() {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [user, setUser] = useState<AuthSessionUser | null>(null);
  const [driveToken, setDriveToken] = useState<string | null>(null);
  const [isAuthBusy, setIsAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Auth modal matching the exact "Entra en RASTREA PISOS" & "Crea tu cuenta" screenshots
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('login');

  const [accountData, setAccountData] = useState<UserAccountData | null>(null);
  const [currentView, setCurrentView] = useState<AppView>('buscar');

  // Filter states: draft updates inside sidebar, applied updates listing on "APLICAR FILTROS"
  const [draftFilters, setDraftFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [appliedFilters, setAppliedFilters] =
    useState<FilterState>(DEFAULT_FILTERS);
  const [sortBy, setSortBy] = useState<SortOption>('recent');
  const [visibleCount, setVisibleCount] = useState(30);

  // Dynamic catalog listings & live CSV synchronizer state
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(() =>
    loadSyncConfig()
  );
  const [catalogListings, setCatalogListings] = useState<PropertyListing[]>(
    () => {
      const cached = loadCachedSyncedListings();
      if (!cached) return PROPERTY_LISTINGS;
      const bundledUrlById = new Map<string, string>();
      const bundledUrlByFingerprint = new Map<string, string>();
      for (const item of PROPERTY_LISTINGS) {
        if (item.listingUrl) {
          bundledUrlById.set(item.id, item.listingUrl);
          bundledUrlByFingerprint.set(
            buildListingFingerprint(item),
            item.listingUrl
          );
        }
      }
      return cached.map((item) => {
        if (item.listingUrl) return item;
        const matchedUrl =
          bundledUrlById.get(item.id) ||
          bundledUrlByFingerprint.get(buildListingFingerprint(item));
        return matchedUrl ? { ...item, listingUrl: matchedUrl } : item;
      });
    }
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const isSyncingRef = useRef(false);
  const catalogRef = useRef(catalogListings);
  catalogRef.current = catalogListings;

  // Sidebar visibility
  const [desktopFiltersVisible, setDesktopFiltersVisible] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Modals & toast
  const [contactListing, setContactListing] = useState<PropertyListing | null>(
    null
  );
  const [whatsappListing, setWhatsappListing] =
    useState<PropertyListing | null>(null);
  const [pendingCategoryConfirm, setPendingCategoryConfirm] = useState<{
    listing: PropertyListing;
    category: UserListingCategory;
  } | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [upgradeReason, setUpgradeReason] =
    useState<UpgradeModalReason>('contact');
  const [promoInvoiceId, setPromoInvoiceId] = useState<string | null>(null);
  const [promoInvoiceMode, setPromoInvoiceMode] = useState<'view' | 'pay'>('pay');
  const [promoAutoPrint, setPromoAutoPrint] = useState(false);

  // Admin preview toggle (starts in Cliente view as requested so admin can verify client UX)
  const [previewAsClient, setPreviewAsClient] = useState(true);
  // Safe downgrade-only preview toggle so Premium users can test Freemium upgrade popups
  const [previewAsFreemium, setPreviewAsFreemium] = useState(false);

  // Strict admin check based on signed-in account email (cannot be spoofed from profile dropdown)
  const isAdmin =
    (user?.email || '').trim().toLowerCase() === 'telealquiler@gmail.com';
  const isClientPreview = isAdmin && previewAsClient;
  const effectiveIsAdmin = isAdmin && !isClientPreview;
  const showAdminCsvControls =
    effectiveIsAdmin && accountData?.profile.role === 'central';
  const canToggleFreemiumPreview = Boolean(
    accountData && accountData.profile.plan === 'premium' && !effectiveIsAdmin
  );
  const isFreemiumRestricted = Boolean(
    accountData &&
      (accountData.profile.plan === 'freemium' || previewAsFreemium) &&
      !effectiveIsAdmin
  );

  const openAuthModal = (mode: AuthModalMode) => {
    setAuthError(null);
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  };

  const showToast = (next: ToastState) => {
    setToast(next);
  };

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    setVisibleCount(30);
  }, [appliedFilters, sortBy]);

  const performSync = useCallback(
    async (
      url: string,
      opts?: {
        silent?: boolean;
        autoSyncEnabled?: boolean;
        intervalMinutes?: number;
      }
    ) => {
      if (isSyncingRef.current) return;
      isSyncingRef.current = true;
      setIsSyncing(true);

      const nextAuto = opts?.autoSyncEnabled;
      const nextInterval = opts?.intervalMinutes;

      setSyncConfig((prev) => {
        const updated: SyncConfig = {
          ...prev,
          sourceUrl: url.trim(),
          autoSyncEnabled: nextAuto ?? prev.autoSyncEnabled,
          intervalMinutes: nextInterval ?? prev.intervalMinutes,
          lastStatus: 'syncing',
          lastError: null,
        };
        saveSyncConfig(updated);
        return updated;
      });

      try {
        const result = await syncListingsFromUrl(url, catalogRef.current);
        setCatalogListings(result.listings);
        saveCachedSyncedListings(result.listings);
        setSyncConfig((prev) => {
          const updated: SyncConfig = {
            ...prev,
            sourceUrl: url.trim(),
            autoSyncEnabled: nextAuto ?? prev.autoSyncEnabled,
            intervalMinutes: nextInterval ?? prev.intervalMinutes,
            lastSyncedAt: result.fetchedAt,
            lastNewItemsAt:
              result.addedCount > 0 ? result.fetchedAt : prev.lastNewItemsAt,
            lastStatus: 'ok',
            lastError: null,
            lastTotalCount: result.listings.length,
            lastAddedCount: result.addedCount,
            lastDuplicatesRemoved: result.duplicatesRemoved,
            mode: 'url',
          };
          saveSyncConfig(updated);
          return updated;
        });

        if (!opts?.silent || result.addedCount > 0) {
          const dupNote =
            result.duplicatesRemoved > 0
              ? `, ${result.duplicatesRemoved} repetidos cribados`
              : '';
          showToast({
            message:
              result.addedCount > 0
                ? `Actualizado: +${result.addedCount} nuevos (${result.listings.length} total${dupNote}).`
                : `Sincronizado (${result.listings.length} anuncios, sin novedades${dupNote}).`,
          });
        }
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'No se pudo sincronizar el listado CSV.';
        setSyncConfig((prev) => {
          const updated: SyncConfig = {
            ...prev,
            lastStatus: 'error',
            lastError: message,
          };
          saveSyncConfig(updated);
          return updated;
        });
        if (!opts?.silent) {
          showToast({ message });
        }
      } finally {
        isSyncingRef.current = false;
        setIsSyncing(false);
      }
    },
    []
  );

  // Auto-sync on mount, on interval, and when returning to the tab
  useEffect(() => {
    if (
      syncConfig.mode !== 'url' ||
      !syncConfig.sourceUrl ||
      !syncConfig.autoSyncEnabled
    ) {
      return;
    }

    const intervalMs = Math.max(1, syncConfig.intervalMinutes) * 60 * 1000;

    // Initial silent check if never synced or stale
    const lastMs = syncConfig.lastSyncedAt
      ? new Date(syncConfig.lastSyncedAt).getTime()
      : 0;
    if (Date.now() - lastMs >= intervalMs) {
      void performSync(syncConfig.sourceUrl, { silent: true });
    }

    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void performSync(syncConfig.sourceUrl, { silent: true });
      }
    }, intervalMs);

    const handleVisibility = () => {
      if (document.hidden) return;
      const latest = loadSyncConfig();
      const latestMs = latest.lastSyncedAt
        ? new Date(latest.lastSyncedAt).getTime()
        : 0;
      if (
        latest.mode === 'url' &&
        latest.autoSyncEnabled &&
        latest.sourceUrl &&
        Date.now() - latestMs >= intervalMs
      ) {
        void performSync(latest.sourceUrl, { silent: true });
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [
    syncConfig.mode,
    syncConfig.sourceUrl,
    syncConfig.autoSyncEnabled,
    syncConfig.intervalMinutes,
    syncConfig.lastSyncedAt,
    performSync,
  ]);

  const handleUpdateAutoSync = (
    autoSyncEnabled: boolean,
    intervalMinutes: number
  ) => {
    setSyncConfig((prev) => {
      const updated: SyncConfig = {
        ...prev,
        autoSyncEnabled,
        intervalMinutes,
      };
      saveSyncConfig(updated);
      return updated;
    });
  };

  const handleImportCsvFile = async (file: File) => {
    try {
      const text = await file.text();
      const importedAt = new Date().toISOString();
      const parsed = parseRastreaPisosCsv(text, catalogRef.current);
      const merged = mergeSyncedListings(
        catalogRef.current,
        parsed,
        importedAt
      );
      setCatalogListings(merged.listings);
      saveCachedSyncedListings(merged.listings);
      setSyncConfig((prev) => {
        const updated: SyncConfig = {
          ...prev,
          lastSyncedAt: importedAt,
          lastNewItemsAt:
            merged.addedCount > 0 ? importedAt : prev.lastNewItemsAt,
          lastStatus: 'ok',
          lastError: null,
          lastTotalCount: merged.listings.length,
          lastAddedCount: merged.addedCount,
          lastDuplicatesRemoved: merged.duplicatesRemoved,
          mode: 'file',
        };
        saveSyncConfig(updated);
        return updated;
      });
      const dupNote =
        merged.duplicatesRemoved > 0
          ? `, ${merged.duplicatesRemoved} repetidos cribados`
          : '';
      showToast({
        message:
          merged.addedCount > 0
            ? `CSV importado: +${merged.addedCount} nuevos (${merged.listings.length} total${dupNote}).`
            : `CSV importado (${merged.listings.length} anuncios, sin novedades${dupNote}).`,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'No se pudo leer el archivo CSV.';
      setSyncConfig((prev) => {
        const updated: SyncConfig = {
          ...prev,
          lastStatus: 'error',
          lastError: message,
        };
        saveSyncConfig(updated);
        return updated;
      });
      showToast({ message });
    }
  };

  const handleResetToBundled = () => {
    setCatalogListings(PROPERTY_LISTINGS);
    saveCachedSyncedListings(null);
    const next: SyncConfig = {
      ...DEFAULT_SYNC_CONFIG,
      sourceUrl: '',
      autoSyncEnabled: false,
      mode: 'bundled',
      lastTotalCount: PROPERTY_LISTINGS.length,
    };
    setSyncConfig(next);
    saveSyncConfig(next);
    showToast({
      message: `Listado base restaurado (${PROPERTY_LISTINGS.length} anuncios).`,
    });
  };

  // Listen to Firebase auth state and restore local manual account session if active
  useEffect(() => {
    const unsubscribe = initAuth(
      (signedInUser, token) => {
        setUser(signedInUser);
        setDriveToken(token);
        const loaded = loadUserAccountData(signedInUser);
        setAccountData(loaded);
        setDraftFilters(loaded.lastFilters);
        setAppliedFilters(loaded.lastFilters);
        setAuthModalOpen(false);
        setIsCheckingAuth(false);
      },
      () => {
        const localUser = loadLocalSession();
        if (localUser) {
          setUser(localUser);
          setDriveToken(null);
          const loaded = loadUserAccountData(localUser);
          setAccountData(loaded);
          setDraftFilters(loaded.lastFilters);
          setAppliedFilters(loaded.lastFilters);
          setAuthModalOpen(false);
          setIsCheckingAuth(false);
          return;
        }
        setUser(null);
        setDriveToken(null);
        setAccountData(null);
        setCurrentView('buscar');
        setAuthModalMode('login');
        setAuthModalOpen(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, []);

  const updateAccountData = (
    updater: (prev: UserAccountData) => UserAccountData
  ) => {
    setAccountData((prev) => {
      if (!prev) return prev;
      const next = updater(prev);
      saveUserAccountData(next);
      return next;
    });
  };

  const ensureSignedIn = (): boolean => {
    if (!user || !accountData) {
      openAuthModal('login');
      return false;
    }
    return true;
  };

  const googleAttemptRef = useRef(0);

  const handleCancelGoogleSignIn = () => {
    googleAttemptRef.current += 1;
    resetGoogleSignInState();
    setIsAuthBusy(false);
    setAuthError(
      'Se canceló la espera. Vuelve a pulsar el botón de Google y completa los pasos en la ventana emergente (o prueba con correo y contraseña).'
    );
  };

  const handleGoogleSignIn = async () => {
    const attemptId = ++googleAttemptRef.current;
    setIsAuthBusy(true);
    setAuthError(null);
    try {
      const result = await googleSignIn();
      if (attemptId !== googleAttemptRef.current) return;
      clearLocalSession();
      setUser(result.user);
      setDriveToken(result.accessToken);
      const loaded = loadUserAccountData(result.user);
      setAccountData(loaded);
      setDraftFilters(loaded.lastFilters);
      setAppliedFilters(loaded.lastFilters);
      setAuthModalOpen(false);
      showToast({
        message: `Bienvenido, ${result.user.displayName}.`,
      });
    } catch (err) {
      if (attemptId !== googleAttemptRef.current) return;
      setAuthError(translateAuthError(err));
    } finally {
      if (attemptId === googleAttemptRef.current) {
        setIsAuthBusy(false);
      }
    }
  };

  const handleEmailSignIn = async (email: string, password: string) => {
    setIsAuthBusy(true);
    setAuthError(null);
    try {
      const signedInUser = await emailSignIn(email, password);
      setUser(signedInUser);
      const loaded = loadUserAccountData(signedInUser);
      setAccountData(loaded);
      setDraftFilters(loaded.lastFilters);
      setAppliedFilters(loaded.lastFilters);
      setAuthModalOpen(false);
      showToast({ message: `Has entrado como ${signedInUser.email}.` });
    } catch (err) {
      setAuthError(translateAuthError(err));
    } finally {
      setIsAuthBusy(false);
    }
  };

  const handleEmailSignUp = async (
    displayName: string,
    email: string,
    phone: string,
    password: string
  ) => {
    setIsAuthBusy(true);
    setAuthError(null);
    try {
      const createdUser = await emailSignUp(displayName, email, password);
      setUser(createdUser);
      const loaded = loadUserAccountData(createdUser);
      const withPhone: UserAccountData = {
        ...loaded,
        profile: {
          ...loaded.profile,
          displayName: displayName.trim() || loaded.profile.displayName,
          phone: phone.trim() || loaded.profile.phone,
        },
      };
      saveUserAccountData(withPhone);
      setAccountData(withPhone);
      setDraftFilters(withPhone.lastFilters);
      setAppliedFilters(withPhone.lastFilters);
      setAuthModalOpen(false);
      showToast({
        message: `Cuenta creada para ${createdUser.email}.`,
      });
    } catch (err) {
      setAuthError(translateAuthError(err));
    } finally {
      setIsAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    setUser(null);
    setDriveToken(null);
    setAccountData(null);
    setCurrentView('buscar');
    setPreviewAsFreemium(false);
    setDraftFilters(DEFAULT_FILTERS);
    setAppliedFilters(DEFAULT_FILTERS);
    openAuthModal('login');
  };

  const handleConnectDrive = async () => {
    const token = await reconnectGoogleDrive();
    setDriveToken(token);
    showToast({ message: 'Google Drive conectado correctamente.' });
  };

  const handleDriveAuthExpired = () => {
    clearAccessToken();
    setDriveToken(null);
  };

  // Cascading location filter options from active catalog
  const provinces = useMemo(
    () => Array.from(new Set(catalogListings.map((p) => p.province))).sort(),
    [catalogListings]
  );

  const cities = useMemo(() => {
    const source =
      draftFilters.provinces.length > 0
        ? catalogListings.filter((p) =>
            draftFilters.provinces.includes(p.province)
          )
        : catalogListings;
    return Array.from(new Set(source.map((p) => p.city))).sort();
  }, [catalogListings, draftFilters.provinces]);

  const neighborhoods = useMemo(() => {
    const source = catalogListings.filter((p) => {
      if (
        draftFilters.provinces.length > 0 &&
        !draftFilters.provinces.includes(p.province)
      ) {
        return false;
      }
      if (
        draftFilters.cities.length > 0 &&
        !draftFilters.cities.includes(p.city)
      ) {
        return false;
      }
      return true;
    });
    return Array.from(new Set(source.map((p) => p.neighborhood))).sort();
  }, [catalogListings, draftFilters.provinces, draftFilters.cities]);

  const availableDates = useMemo(
    () => getAvailablePublicationDates(catalogListings),
    [catalogListings]
  );

  const lists = accountData || EMPTY_LISTS;

  // Count how many distinct listings share each normalized 9-digit owner phone
  const { ownerAdCounts, repeatedOwnersCount } = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of catalogListings) {
      const ph = normalizePhoneDigits(item.phoneFull);
      if (!ph) continue;
      counts.set(ph, (counts.get(ph) || 0) + 1);
    }
    let repeated = 0;
    for (const c of counts.values()) {
      if (c > 1) repeated += 1;
    }
    return { ownerAdCounts: counts, repeatedOwnersCount: repeated };
  }, [catalogListings]);

  // Shared helper so live facet counts and visibleListings stay strictly in sync
  const matchesFilterItem = useCallback(
    (
      item: PropertyListing,
      filters: FilterState,
      options?: {
        ignoreProvinces?: boolean;
        ignoreCities?: boolean;
        ignoreNeighborhoods?: boolean;
        ignoreDates?: boolean;
        ignoreOwnerRepeat?: boolean;
      }
    ): boolean => {
      const hasPhoneLookup = filters.phoneQuery.replace(/\D/g, '').length > 0;
      const hasRefLookup = filters.referenceQuery.trim().length > 0;
      if (hasPhoneLookup || hasRefLookup) {
        if (hasPhoneLookup && !matchesPhoneQuery(item, filters.phoneQuery)) {
          return false;
        }
        if (hasRefLookup && !matchesReferenceQuery(item, filters.referenceQuery)) {
          return false;
        }
        return true;
      }

      if (
        !shouldShowListingByStatus(
          {
            isFavorite: lists.favorites.includes(item.id),
            isContacted: lists.contacted.includes(item.id),
            hasWhatsAppMessage: Boolean(lists.whatsappMessages?.[item.id]),
            isDiscarded: lists.discarded.includes(item.id),
            isUnavailable: lists.unavailable.includes(item.id),
            isRented: lists.rented.includes(item.id),
          },
          filters
        )
      ) {
        return false;
      }

      if (!options?.ignoreOwnerRepeat && filters.ownerRepeatFilter === 'repeated') {
        const ph = normalizePhoneDigits(item.phoneFull);
        if ((ownerAdCounts.get(ph) || 0) < 2) return false;
      }

      if (
        !options?.ignoreProvinces &&
        filters.provinces.length > 0 &&
        !filters.provinces.includes(item.province)
      ) {
        return false;
      }
      if (
        !options?.ignoreCities &&
        filters.cities.length > 0 &&
        !filters.cities.includes(item.city)
      ) {
        return false;
      }
      if (
        !options?.ignoreNeighborhoods &&
        filters.neighborhoods.length > 0 &&
        !filters.neighborhoods.includes(item.neighborhood)
      ) {
        return false;
      }

      if (filters.minPrice) {
        const min = Number(filters.minPrice);
        if (!Number.isNaN(min) && item.price < min) return false;
      }
      if (filters.maxPrice) {
        const max = Number(filters.maxPrice);
        if (!Number.isNaN(max) && item.price > max) return false;
      }

      if (
        !options?.ignoreDates &&
        !matchesPublicationDateRange(
          item.publishedDate,
          filters.publicationDateFrom,
          filters.publicationDateTo
        )
      ) {
        return false;
      }

      return true;
    },
    [lists, ownerAdCounts]
  );

  const appliedHasDirectLookup =
    appliedFilters.phoneQuery.replace(/\D/g, '').length > 0 ||
    appliedFilters.referenceQuery.trim().length > 0;

  // Live faceted counts for the filter drawer/sidebar based on draftFilters
  const facetCounts = useMemo<FilterFacetCounts>(() => {
    const draftHasDirectLookup =
      draftFilters.phoneQuery.replace(/\D/g, '').length > 0 ||
      draftFilters.referenceQuery.trim().length > 0;
    const dedupeByPhone =
      !draftHasDirectLookup && draftFilters.ownerRepeatFilter === 'unique';
    const countItems = (items: PropertyListing[], forceUnique = false): number => {
      if (!forceUnique && !dedupeByPhone) return items.length;
      const seenPhones = new Set<string>();
      let count = 0;
      for (const item of items) {
        const ph = normalizePhoneDigits(item.phoneFull);
        if (!ph) {
          count += 1;
          continue;
        }
        if (!seenPhones.has(ph)) {
          seenPhones.add(ph);
          count += 1;
        }
      }
      return count;
    };

    const countByKey = (
      items: PropertyListing[],
      getKey: (item: PropertyListing) => string | null
    ): Record<string, number> => {
      const buckets = new Map<string, PropertyListing[]>();
      for (const item of items) {
        const key = getKey(item);
        if (!key) continue;
        const arr = buckets.get(key);
        if (arr) {
          arr.push(item);
        } else {
          buckets.set(key, [item]);
        }
      }
      const result: Record<string, number> = {};
      for (const [key, group] of buckets.entries()) {
        result[key] = countItems(group);
      }
      return result;
    };

    const provinceBase = catalogListings.filter((item) =>
      matchesFilterItem(item, draftFilters, {
        ignoreProvinces: true,
        ignoreCities: true,
        ignoreNeighborhoods: true,
      })
    );
    const cityBase = catalogListings.filter((item) =>
      matchesFilterItem(item, draftFilters, {
        ignoreCities: true,
        ignoreNeighborhoods: true,
      })
    );
    const neighborhoodBase = catalogListings.filter((item) =>
      matchesFilterItem(item, draftFilters, {
        ignoreNeighborhoods: true,
      })
    );
    const dateBase = catalogListings.filter((item) =>
      matchesFilterItem(item, draftFilters, {
        ignoreDates: true,
      })
    );
    const ownerBase = catalogListings.filter((item) =>
      matchesFilterItem(item, draftFilters, {
        ignoreOwnerRepeat: true,
      })
    );

    const exactMatches = catalogListings.filter((item) =>
      matchesFilterItem(item, draftFilters)
    );

    const contactedBase = catalogListings.filter(
      (item) =>
        matchesFilterItem(item, { ...draftFilters, hideContacted: false }) &&
        lists.contacted.includes(item.id) &&
        !lists.whatsappMessages?.[item.id]
    );
    const discardedBase = catalogListings.filter(
      (item) =>
        matchesFilterItem(item, { ...draftFilters, hideDiscarded: false }) &&
        lists.discarded.includes(item.id)
    );
    const unavailableBase = catalogListings.filter(
      (item) =>
        matchesFilterItem(item, { ...draftFilters, hideUnavailable: false }) &&
        lists.unavailable.includes(item.id)
    );
    const favoritesBase = catalogListings.filter(
      (item) =>
        matchesFilterItem(item, { ...draftFilters, onlyFavorites: false }) &&
        lists.favorites.includes(item.id)
    );

    const ownerRepeatedItems = ownerBase.filter((item) => {
      const ph = normalizePhoneDigits(item.phoneFull);
      return (ownerAdCounts.get(ph) || 0) >= 2;
    });

    return {
      total: countItems(exactMatches),
      provinces: countByKey(provinceBase, (item) => item.province),
      cities: countByKey(cityBase, (item) => item.city),
      neighborhoods: countByKey(neighborhoodBase, (item) => item.neighborhood),
      dates: countByKey(dateBase, (item) =>
        normalizeSpanishDate(item.publishedDate)
      ),
      contacted: countItems(contactedBase),
      discarded: countItems(discardedBase),
      unavailable: countItems(unavailableBase),
      favorites: countItems(favoritesBase),
      ownerAll: ownerBase.length,
      ownerUnique: countItems(ownerBase, true),
      ownerRepeated: ownerRepeatedItems.length,
    };
  }, [catalogListings, draftFilters, lists, matchesFilterItem, ownerAdCounts]);

  // Filtered & sorted listings strictly isolated per signed-in user
  const visibleListings = useMemo(() => {
    const filtered = catalogListings.filter((item) =>
      matchesFilterItem(item, appliedFilters)
    );

    const sorted = [...filtered];
    if (sortBy === 'price-asc') {
      sorted.sort((a, b) => a.price - b.price);
    } else if (sortBy === 'price-desc') {
      sorted.sort((a, b) => b.price - a.price);
    } else {
      sorted.sort((a, b) => {
        const keyA = parseSpanishDateKey(a.publishedDate) ?? -1;
        const keyB = parseSpanishDateKey(b.publishedDate) ?? -1;
        if (keyB !== keyA) return keyB - keyA;
        const addA = a.addedAt ? new Date(a.addedAt).getTime() : 0;
        const addB = b.addedAt ? new Date(b.addedAt).getTime() : 0;
        if (addB !== addA) return addB - addA;
        return a.daysAgo - b.daysAgo;
      });
    }

    if (!appliedHasDirectLookup && appliedFilters.ownerRepeatFilter === 'unique') {
      const seenPhones = new Set<string>();
      return sorted.filter((item) => {
        const ph = normalizePhoneDigits(item.phoneFull);
        if (!ph) return true;
        if (seenPhones.has(ph)) return false;
        seenPhones.add(ph);
        return true;
      });
    }

    return sorted;
  }, [
    catalogListings,
    appliedFilters,
    appliedHasDirectLookup,
    matchesFilterItem,
    sortBy,
  ]);

  const averagePrice = useMemo(
    () => calculateAveragePrice(visibleListings),
    [visibleListings]
  );

  const sketchMap = useMemo(
    () => assignListingSketches(visibleListings),
    [visibleListings]
  );

  // Per-user list mutations (prompt login modal if signed out)
  const handleToggleFavorite = (id: string) => {
    if (!ensureSignedIn()) return;
    updateAccountData((prev) => {
      const exists = prev.favorites.includes(id);
      const favorites = exists
        ? prev.favorites.filter((x) => x !== id)
        : [id, ...prev.favorites];
      showToast({
        message: exists
          ? 'Quitado de tus favoritos.'
          : 'Guardado en tus favoritos.',
        actionLabel: exists ? undefined : 'Ver',
        actionView: exists ? undefined : 'favoritos',
      });
      return { ...prev, favorites };
    });
  };

  const applyToggleCategory = (id: string, category: UserListingCategory) => {
    updateAccountData((prev) => {
      const currentList = prev[category];
      const alreadyIn = currentList.includes(id);

      const next: UserAccountData = {
        ...prev,
        [category]: alreadyIn
          ? currentList.filter((x) => x !== id)
          : [id, ...currentList],
      };

      if (category === 'contacted' && !alreadyIn) {
        next.contactedAt = {
          ...prev.contactedAt,
          [id]: new Date().toISOString(),
        };
      }

      if (
        !alreadyIn &&
        (category === 'discarded' ||
          category === 'unavailable' ||
          category === 'rented')
      ) {
        if (category !== 'discarded') {
          next.discarded = prev.discarded.filter((x) => x !== id);
        }
        if (category !== 'unavailable') {
          next.unavailable = prev.unavailable.filter((x) => x !== id);
        }
        if (category !== 'rented') {
          next.rented = prev.rented.filter((x) => x !== id);
        }
      }

      const meta = CATEGORY_TO_META[category];
      showToast({
        message: alreadyIn
          ? `Anuncio devuelto desde ${meta.label} a tu listado.`
          : category === 'contacted' && !appliedFilters.hideContacted
          ? 'Anuncio marcado como «Ya he contactado» y resaltado en gris oscuro en tu listado.'
          : `Movido a ${meta.label} (solo para tu cuenta).`,
        actionLabel: alreadyIn ? undefined : 'Ver lista',
        actionView: alreadyIn ? undefined : meta.view,
      });

      return next;
    });
  };

  const handleToggleCategory = (id: string, category: UserListingCategory) => {
    if (!ensureSignedIn()) return;
    const alreadyIn = lists[category].includes(id);
    if (alreadyIn) {
      applyToggleCategory(id, category);
      return;
    }
    const targetListing = catalogListings.find((item) => item.id === id);
    if (!targetListing) return;
    setPendingCategoryConfirm({ listing: targetListing, category });
  };

  const handleRestoreListing = (id: string, category: UserListingCategory) => {
    updateAccountData((prev) => ({
      ...prev,
      [category]: prev[category].filter((x) => x !== id),
    }));
    showToast({ message: 'Anuncio restaurado a tu listado principal.' });
  };

  const handleOpenContact = (listing: PropertyListing) => {
    if (!ensureSignedIn()) return;
    if (isFreemiumRestricted) {
      setUpgradeReason('contact');
      setUpgradeModalOpen(true);
      return;
    }
    setContactListing(listing);
  };

  const handleOpenWhatsApp = (listing: PropertyListing) => {
    if (!ensureSignedIn()) return;
    if (isFreemiumRestricted) {
      setUpgradeReason('whatsapp');
      setUpgradeModalOpen(true);
      return;
    }
    setWhatsappListing(listing);
  };

  const handleOpenPhotos = (listing: PropertyListing) => {
    if (!ensureSignedIn()) return;
    if (isFreemiumRestricted) {
      setUpgradeReason('photos');
      setUpgradeModalOpen(true);
      return;
    }
    setContactListing(listing);
  };

  const handleStartPromoUpgrade = () => {
    if (!ensureSignedIn() || !accountData) return;
    setUpgradeModalOpen(false);
    const existingPendingPromo = accountData.invoices.find(
      (inv) => inv.status === 'Pendiente' && inv.amount === PROMO_PREMIUM_PRICE
    );
    if (existingPendingPromo) {
      setPromoInvoiceId(existingPendingPromo.id);
      setPromoInvoiceMode('pay');
      setPromoAutoPrint(false);
      return;
    }
    const promoInvoice = createPendingInvoice(
      accountData.invoices,
      PROMO_PREMIUM_CONCEPT,
      PROMO_PREMIUM_PRICE
    );
    updateAccountData((prev) => ({
      ...prev,
      invoices: [promoInvoice, ...prev.invoices],
    }));
    setPromoInvoiceId(promoInvoice.id);
    setPromoInvoiceMode('pay');
    setPromoAutoPrint(false);
  };

  const handleWhatsAppSent = (listingId: string, sentMessage: string) => {
    const nowIso = new Date().toISOString();
    updateAccountData((prev) => ({
      ...prev,
      contacted: prev.contacted.includes(listingId)
        ? prev.contacted
        : [listingId, ...prev.contacted],
      contactedAt: {
        ...prev.contactedAt,
        [listingId]: prev.contactedAt[listingId] || nowIso,
      },
      whatsappMessages: {
        ...(prev.whatsappMessages || {}),
        [listingId]: sentMessage,
      },
      whatsappSentAt: {
        ...(prev.whatsappSentAt || {}),
        [listingId]: nowIso,
      },
    }));
    showToast({
      message:
        'Enviado mensaje por WhatsApp. Anuncio marcado como «Ya he contactado» y resaltado en gris oscuro en tu listado.',
    });
  };

  const handleReportRented = (listing: PropertyListing) => {
    if (!ensureSignedIn()) return;
    setPendingCategoryConfirm({ listing, category: 'rented' });
  };

  const handleSaveContact = (
    listingId: string,
    note: string,
    markContacted: boolean
  ) => {
    updateAccountData((prev) => {
      const nextNotes = { ...prev.notes };
      if (note) {
        nextNotes[listingId] = note;
      } else {
        delete nextNotes[listingId];
      }

      const nextContacted =
        markContacted && !prev.contacted.includes(listingId)
          ? [listingId, ...prev.contacted]
          : prev.contacted;

      const nextContactedAt = markContacted
        ? {
            ...prev.contactedAt,
            [listingId]: prev.contactedAt[listingId] || new Date().toISOString(),
          }
        : prev.contactedAt;

      return {
        ...prev,
        notes: nextNotes,
        contacted: nextContacted,
        contactedAt: nextContactedAt,
      };
    });

    showToast({
      message: markContacted
        ? 'Movido a tu lista de Contactados.'
        : 'Nota privada guardada.',
      actionLabel: markContacted ? 'Ver lista' : undefined,
      actionView: markContacted ? 'contactados' : undefined,
    });
  };

  const handleConfirmPendingCategory = () => {
    if (!pendingCategoryConfirm) return;
    applyToggleCategory(
      pendingCategoryConfirm.listing.id,
      pendingCategoryConfirm.category
    );
    setPendingCategoryConfirm(null);
  };

  const handleApplyFilters = () => {
    setAppliedFilters(draftFilters);
    if (accountData) {
      updateAccountData((prev) => ({
        ...prev,
        lastFilters: draftFilters,
      }));
    }
    setMobileFiltersOpen(false);
    showToast({ message: 'Filtros aplicados.' });
  };

  const handleResetFilters = () => {
    setDraftFilters(DEFAULT_FILTERS);
    setAppliedFilters(DEFAULT_FILTERS);
    if (accountData) {
      updateAccountData((prev) => ({
        ...prev,
        lastFilters: DEFAULT_FILTERS,
      }));
    }
    showToast({ message: 'Filtros restablecidos.' });
  };

  const handleUpdateProfile = (profile: UserProfile) => {
    updateAccountData((prev) => ({
      ...prev,
      profile: isAdmin
        ? profile
        : {
            ...profile,
            role: prev.profile.role,
            plan: prev.profile.plan,
          },
    }));
  };

  const handleAddSupportMessage = (subject: string, message: string) => {
    updateAccountData((prev) => ({
      ...prev,
      supportMessages: [
        {
          id: `msg-${Date.now()}`,
          subject,
          message,
          createdAt: new Date().toISOString(),
        },
        ...prev.supportMessages,
      ],
    }));
  };

  const handleRestoreBackup = (data: UserAccountData, fileName: string) => {
    if (!user) return;
    const merged: UserAccountData = {
      ...loadUserAccountData(user),
      ...data,
      ownerId: user.uid,
      ownerEmail: user.email,
      version: APP_VERSION,
      updatedAt: new Date().toISOString(),
    };
    saveUserAccountData(merged);
    setAccountData(merged);
    setDraftFilters(merged.lastFilters);
    setAppliedFilters(merged.lastFilters);
    showToast({
      message: `Copia "${fileName}" restaurada en tu cuenta.`,
    });
  };

  const handlePayInvoice = (
    invoiceId: string,
    method: PaymentMethod,
    billingDetails: BillingCheckoutDetails
  ) => {
    updateAccountData((prev) => {
      const target = prev.invoices.find((inv) => inv.id === invoiceId);
      if (!target || target.status === 'Pagada') return prev;
      const nextInvoices = prev.invoices.map((inv) =>
        inv.id === invoiceId ? markInvoicePaid(inv, method) : inv
      );
      return {
        ...prev,
        invoices: nextInvoices,
        profile: {
          ...prev.profile,
          displayName: billingDetails.displayName || prev.profile.displayName,
          phone: billingDetails.phone || prev.profile.phone,
          taxId: billingDetails.taxId || prev.profile.taxId,
          billingAddress:
            billingDetails.billingAddress || prev.profile.billingAddress,
          plan: 'premium',
        },
      };
    });
    setPreviewAsFreemium(false);
    showToast({
      message:
        'Factura abonada (simulación) y generada con tus datos fiscales. Tu cuenta ya es Premium.',
    });
  };

  const pendingInvoicesCount = accountData
    ? accountData.invoices.filter((inv) => inv.status === 'Pendiente').length
    : 0;

  const activePromoInvoice =
    promoInvoiceId && accountData
      ? accountData.invoices.find((inv) => inv.id === promoInvoiceId) || null
      : null;

  if (isCheckingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f4f6f9]">
        <div className="flex flex-col items-center gap-3">
          <div className="h-9 w-9 animate-spin rounded-full border-4 border-[#dce3ec] border-t-[#ff4d36]" />
          <p className="text-sm font-medium text-[#5c6f84]">
            Cargando RastreaPisos...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#eceff4] text-[#0f2342]">
      <Header
        isAuthenticated={Boolean(user && accountData)}
        isAdmin={effectiveIsAdmin}
        canToggleClientPreview={isAdmin}
        isClientPreview={isClientPreview}
        onToggleClientPreview={() => setPreviewAsClient((prev) => !prev)}
        canToggleFreemiumPreview={canToggleFreemiumPreview}
        isFreemiumPreview={previewAsFreemium}
        onToggleFreemiumPreview={() => {
          setPreviewAsFreemium((prev) => {
            const next = !prev;
            showToast({
              message: next
                ? 'Modo prueba Freemium activado: ya puedes comprobar los mensajes de CONTACTAR, CHATEAR y VER FOTOS.'
                : 'Has vuelto a tu plan Premium.',
            });
            return next;
          });
        }}
        currentView={currentView}
        favoritesCount={lists.favorites.length}
        counts={{
          contacted: lists.contacted.length,
          discarded: lists.discarded.length,
          unavailable: lists.unavailable.length,
          rented: lists.rented.length,
          pendingInvoices: pendingInvoicesCount,
        }}
        onNavigate={(view) => {
          setCurrentView(view);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onOpenAuth={openAuthModal}
        onLogout={() => void handleLogout()}
        userEmail={user?.email ?? null}
        lastNewItemsAt={syncConfig.lastNewItemsAt}
        userInfo={
          accountData
            ? {
                displayName: accountData.profile.displayName,
                email: accountData.profile.email,
                roleLabel: isClientPreview
                  ? USER_ROLE_LABELS.cliente
                  : USER_ROLE_LABELS[accountData.profile.role],
                planLabel: isFreemiumRestricted
                  ? USER_PLAN_LABELS.freemium
                  : USER_PLAN_LABELS[accountData.profile.plan],
                isPremium: !isFreemiumRestricted && accountData.profile.plan === 'premium',
              }
            : null
        }
      />

      <main className="mx-auto max-w-6xl px-3 py-3 sm:px-5 lg:py-4">
        {currentView === 'buscar' || !accountData ? (
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
            {/* Desktop filter sidebar */}
            {desktopFiltersVisible && (
              <div className="hidden lg:block">
                <FilterSidebar
                  draftFilters={draftFilters}
                  onChange={setDraftFilters}
                  onApply={handleApplyFilters}
                  onHide={() => setDesktopFiltersVisible(false)}
                  onReset={handleResetFilters}
                  provinces={provinces}
                  cities={cities}
                  neighborhoods={neighborhoods}
                  availableDates={availableDates}
                  favoritesCount={lists.favorites.length}
                  repeatedOwnersCount={repeatedOwnersCount}
                  facetCounts={facetCounts}
                />
              </div>
            )}

            {/* Mobile filter slide-over drawer */}
            {mobileFiltersOpen && (
              <div
                className="fixed inset-0 z-40 flex bg-[#06143d]/45 lg:hidden"
                role="dialog"
                aria-modal="true"
                aria-label="Filtros"
                onClick={() => setMobileFiltersOpen(false)}
              >
                <div
                  className="h-full w-full max-w-[340px] overflow-y-auto bg-[#f4f6f9] p-3.5 shadow-xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="mb-3 flex items-center justify-between">
                    <span className="font-display text-base font-extrabold text-[#0f2342]">
                      Filtros
                    </span>
                    <button
                      type="button"
                      onClick={() => setMobileFiltersOpen(false)}
                      aria-label="Cerrar filtros"
                      className="rounded-lg p-1.5 text-[#5c6f84] hover:bg-white"
                    >
                      <X className="h-5 w-5" />
                    </button>
                  </div>
                  <FilterSidebar
                    draftFilters={draftFilters}
                    onChange={setDraftFilters}
                    onApply={handleApplyFilters}
                    onHide={() => setMobileFiltersOpen(false)}
                    onReset={handleResetFilters}
                    provinces={provinces}
                    cities={cities}
                    neighborhoods={neighborhoods}
                    availableDates={availableDates}
                    favoritesCount={lists.favorites.length}
                    repeatedOwnersCount={repeatedOwnersCount}
                    facetCounts={facetCounts}
                    isMobileDrawer
                  />
                </div>
              </div>
            )}

            {/* Listings column */}
            <section className="min-w-0 flex-1 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2.5 md:flex-nowrap">
                {/* Left: Filters toggle */}
                <div className="shrink-0">
                  <button
                    type="button"
                    onClick={() => setMobileFiltersOpen((prev) => !prev)}
                    aria-expanded={mobileFiltersOpen}
                    className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-[#cfd6df] bg-white px-3 py-1 text-[#0f2342] transition-colors hover:bg-slate-50 lg:hidden"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[#ff4d36]" />
                    <span className="flex flex-col items-center text-center text-[11px] font-bold leading-tight whitespace-nowrap">
                      <span>Ver/ocultar</span>
                      <span>Filtros</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDesktopFiltersVisible((prev) => !prev)}
                    aria-expanded={desktopFiltersVisible}
                    className="hidden h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-[#cfd6df] bg-white px-3 py-1 text-[#0f2342] transition-colors hover:bg-slate-50 lg:inline-flex"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[#ff4d36]" />
                    <span className="flex flex-col items-center text-center text-[11px] font-bold leading-tight whitespace-nowrap">
                      <span>Ver/ocultar</span>
                      <span>Filtros</span>
                    </span>
                  </button>
                </div>

                {/* Center: Count + average price + color legend */}
                <div className="order-3 flex w-full flex-col items-center text-center leading-tight md:order-none md:w-auto md:flex-1">
                  <p className="text-[13px] text-[#5c6f84] tabular-nums">
                    <strong className="font-bold text-[#0f2342]">
                      {visibleListings.length}
                    </strong>{' '}
                    {visibleListings.length === 1 ? 'anuncio' : 'anuncios'}
                    {averagePrice !== null && (
                      <span>
                        {' '}
                        · Precio medio:{' '}
                        <strong className="font-bold text-[#0f2342]">
                          {Math.round(averagePrice)} €
                        </strong>
                      </span>
                    )}
                  </p>
                  {averagePrice !== null && (
                    <p className="hidden text-[11px] text-[#5c6f84] tabular-nums md:block">
                      <span className="font-semibold text-[#0b7a4b]">
                        Verde: &lt; media
                      </span>
                      {' · '}
                      <span className="font-semibold text-[#0073b7]">
                        Azul: media a +99 €
                      </span>
                      {' · '}
                      <span className="font-semibold text-[#ea580c]">
                        Naranja: +100 € o más
                      </span>
                    </p>
                  )}
                  {syncConfig.lastNewItemsAt && (
                    <p className="text-[11px] font-medium text-[#0b7a4b] tabular-nums md:hidden">
                      ÚLTIMA ACTUALIZACIÓN:{' '}
                      {new Date(syncConfig.lastNewItemsAt).toLocaleDateString(
                        'es-ES'
                      )}
                    </p>
                  )}
                </div>

                {/* Right: Admin controls (if visible) + Sort */}
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                  {showAdminCsvControls &&
                    syncConfig.mode === 'url' &&
                    syncConfig.sourceUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          void performSync(syncConfig.sourceUrl, {
                            silent: false,
                          })
                        }
                        disabled={isSyncing}
                        title="Actualizar anuncios desde la URL de origen"
                        className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#cfd6df] bg-white px-3 text-xs font-bold text-[#0f2342] transition-colors hover:bg-slate-50 disabled:opacity-60"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 text-[#ff4d36] ${
                            isSyncing ? 'animate-spin' : ''
                          }`}
                        />
                        <span>
                          {isSyncing ? 'Actualizando...' : 'Actualizar'}
                        </span>
                      </button>
                    )}

                  {showAdminCsvControls && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!ensureSignedIn()) return;
                        setCurrentView('perfil');
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#cfd6df] bg-white px-3 text-xs font-bold text-[#0f2342] transition-colors hover:border-[#ff4d36] hover:text-[#ff4d36]"
                    >
                      <Link2 className="h-3.5 w-3.5 text-[#ff4d36]" />
                      <span className="hidden sm:inline">Origen CSV</span>
                    </button>
                  )}

                  <label
                    htmlFor="sort-select"
                    className="hidden text-xs font-semibold text-[#5c6f84] sm:inline"
                  >
                    Ordenar:
                  </label>
                  <select
                    id="sort-select"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as SortOption)}
                    className="h-9 rounded-lg border border-[#cfd6df] bg-white px-2.5 text-[13px] font-medium text-[#0f2342] focus:border-[#0f2342] focus:outline-none"
                  >
                    <option value="recent">Más recientes</option>
                    <option value="price-asc">Precio: menor a mayor</option>
                    <option value="price-desc">Precio: mayor a menor</option>
                  </select>
                </div>
              </div>

              <div className="pt-0.5 text-center leading-snug">
                <p className="text-[13px] font-bold text-[#5c6f84] tabular-nums">
                  {visibleListings.length}{' '}
                  {visibleListings.length === 1 ? 'resultado' : 'resultados'}
                </p>
                {appliedHasDirectLookup ? (
                  <p className="text-[12px] font-semibold text-[#0073b7]">
                    (Se omitieron los filtros para encontrar directamente el anuncio)
                    {' · '}
                    <button
                      type="button"
                      onClick={() => {
                        const cleared: FilterState = {
                          ...appliedFilters,
                          phoneQuery: '',
                          referenceQuery: '',
                        };
                        setDraftFilters((prev) => ({
                          ...prev,
                          phoneQuery: '',
                          referenceQuery: '',
                        }));
                        setAppliedFilters(cleared);
                        if (accountData) {
                          updateAccountData((prev) => ({
                            ...prev,
                            lastFilters: cleared,
                          }));
                        }
                      }}
                      className="font-bold text-[#ff4d36] underline-offset-2 hover:underline"
                    >
                      Quitar búsqueda
                    </button>
                  </p>
                ) : (
                  <p className="text-[12px] font-semibold text-[#64748b]">
                    (Tras aplicar tus filtros preferidos)
                  </p>
                )}
              </div>

              {visibleListings.length === 0 ? (
                <div className="rounded-xl border border-[#dce3ec] bg-white p-10 text-center">
                  <h2 className="font-display text-lg font-extrabold text-[#0f2342]">
                    {isPublishedToday(appliedFilters.publicationDateFrom) &&
                    isPublishedToday(appliedFilters.publicationDateTo)
                      ? 'Todavía no hay anuncios nuevos de hoy'
                      : 'No hay anuncios con estos filtros'}
                  </h2>
                  <p className="mx-auto mt-2 max-w-md text-sm text-[#5c6f84]">
                    {isPublishedToday(appliedFilters.publicationDateFrom) &&
                    isPublishedToday(appliedFilters.publicationDateTo)
                      ? 'Cuando entren anuncios con la fecha de hoy aparecerán aquí marcados como NUEVO. Puedes ampliar el rango de fechas o limpiar filtros.'
                      : 'Prueba a ampliar el rango de fechas, el precio o cambiar de zona. Recuerda que los anuncios descartados, no disponibles, alquilados o contactados se guardan en Mi cuenta.'}
                  </p>
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="mt-5 h-10 rounded-lg bg-[#ff4d36] px-5 text-sm font-bold text-white hover:bg-[#e63e28]"
                  >
                    Limpiar filtros
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {visibleListings.slice(0, visibleCount).map((listing, index) => (
                    <ListingCard
                      key={listing.id}
                      listing={listing}
                      isFavorite={lists.favorites.includes(listing.id)}
                      isContacted={lists.contacted.includes(listing.id)}
                      isDiscarded={lists.discarded.includes(listing.id)}
                      isUnavailable={lists.unavailable.includes(listing.id)}
                      isRented={lists.rented.includes(listing.id)}
                      note={lists.notes[listing.id]}
                      onToggleFavorite={handleToggleFavorite}
                      onToggleCategory={handleToggleCategory}
                      onOpenContact={handleOpenContact}
                      onOpenWhatsApp={handleOpenWhatsApp}
                      onOpenPhotos={handleOpenPhotos}
                      onReportRented={handleReportRented}
                      ownerAdsCount={
                        ownerAdCounts.get(normalizePhoneDigits(listing.phoneFull)) || 1
                      }
                      averagePrice={averagePrice}
                      sketchImageUrl={sketchMap.get(listing.id)?.src}
                      sketchFlipped={sketchMap.get(listing.id)?.flipped}
                      photoButtonVariant={index % 2 === 1 ? 'orange' : 'navy'}
                      sentWhatsAppMessage={lists.whatsappMessages?.[listing.id]}
                      sentWhatsAppAt={lists.whatsappSentAt?.[listing.id]}
                      requiresUpgrade={isFreemiumRestricted}
                    />
                  ))}
                  {visibleListings.length > visibleCount && (
                    <div className="flex justify-center pt-2">
                      <button
                        type="button"
                        onClick={() => setVisibleCount((prev) => prev + 30)}
                        className="h-11 rounded-lg border border-[#cfd6df] bg-white px-6 text-sm font-bold text-[#0f2342] transition-colors hover:bg-slate-50"
                      >
                        Cargar más anuncios (quedan{' '}
                        {visibleListings.length - visibleCount})
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="mx-auto max-w-4xl">
            <AccountViews
              view={currentView}
              allListings={catalogListings}
              accountData={accountData}
              driveToken={driveToken}
              onConnectDrive={handleConnectDrive}
              onDriveAuthExpired={handleDriveAuthExpired}
              onRestoreBackup={handleRestoreBackup}
              onUpdateProfile={handleUpdateProfile}
              onAddSupportMessage={handleAddSupportMessage}
              onToggleFavorite={handleToggleFavorite}
              onToggleCategory={handleToggleCategory}
              onRestoreListing={handleRestoreListing}
              onOpenContact={handleOpenContact}
              onOpenWhatsApp={handleOpenWhatsApp}
              onOpenPhotos={handleOpenPhotos}
              onReportRented={handleReportRented}
              onBackToSearch={() => setCurrentView('buscar')}
              onNotify={(msg) => showToast({ message: msg })}
              syncConfig={syncConfig}
              bundledCount={PROPERTY_LISTINGS.length}
              isSyncing={isSyncing}
              onSyncFromUrl={(url, autoSyncEnabled, intervalMinutes) =>
                performSync(url, {
                  silent: false,
                  autoSyncEnabled,
                  intervalMinutes,
                })
              }
              onUpdateAutoSync={handleUpdateAutoSync}
              onImportCsvFile={handleImportCsvFile}
              onResetToBundled={handleResetToBundled}
              onPayInvoice={handlePayInvoice}
              onOpenFacturas={() => {
                setCurrentView('facturas');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              isAdmin={effectiveIsAdmin}
              requiresUpgrade={isFreemiumRestricted}
            />
          </div>
        )}
      </main>

      {/* Entra en RASTREA PISOS / Crea tu cuenta Modal matching both screenshots */}
      <AuthModal
        open={authModalOpen}
        mode={authModalMode}
        onModeChange={setAuthModalMode}
        onClose={() => setAuthModalOpen(false)}
        onGoogleSignIn={handleGoogleSignIn}
        onCancelGoogleSignIn={handleCancelGoogleSignIn}
        onEmailSignIn={handleEmailSignIn}
        onEmailSignUp={handleEmailSignUp}
        isBusy={isAuthBusy}
        errorMessage={authError}
        onClearError={() => setAuthError(null)}
      />

      {/* Contact Modal */}
      <ContactModal
        listing={contactListing}
        initialNote={
          contactListing ? lists.notes[contactListing.id] || '' : ''
        }
        isAlreadyContacted={
          contactListing ? lists.contacted.includes(contactListing.id) : false
        }
        onClose={() => setContactListing(null)}
        onSaveContact={handleSaveContact}
      />

      {/* WhatsApp Chat Modal */}
      <WhatsAppModal
        listing={whatsappListing}
        userDisplayName={
          accountData?.profile.displayName || user?.displayName || ''
        }
        onClose={() => setWhatsappListing(null)}
        onMarkContacted={handleWhatsAppSent}
      />

      {/* Freemium Upgrade Modal */}
      <UpgradeModal
        open={upgradeModalOpen}
        reason={upgradeReason}
        onClose={() => setUpgradeModalOpen(false)}
        onUpgrade={handleStartPromoUpgrade}
      />

      {/* Promotional 10€ Checkout Invoice Modal */}
      {accountData && (
        <InvoiceModal
          invoice={activePromoInvoice}
          mode={promoInvoiceMode}
          profile={accountData.profile}
          autoPrint={promoAutoPrint}
          onAutoPrintHandled={() => setPromoAutoPrint(false)}
          onClose={() => {
            setPromoInvoiceId(null);
            setPromoAutoPrint(false);
          }}
          onSwitchToPay={() => {
            setPromoAutoPrint(false);
            setPromoInvoiceMode('pay');
          }}
          onConfirmPay={(invoiceId, method, billingDetails) => {
            handlePayInvoice(invoiceId, method, billingDetails);
            setPromoAutoPrint(false);
            setPromoInvoiceMode('view');
          }}
        />
      )}

      {/* Confirmation dialog for Ya he contactado / Descartar / No disponible / Alquilado */}
      <ConfirmModal
        open={Boolean(pendingCategoryConfirm)}
        title={
          pendingCategoryConfirm
            ? `${CATEGORY_TO_META[pendingCategoryConfirm.category].confirmTitle} (${formatRastreaReference(pendingCategoryConfirm.listing)})`
            : ''
        }
        description={
          pendingCategoryConfirm?.category === 'contacted' &&
          !appliedFilters.hideContacted
            ? 'Al aceptar se marcará como contactado y se mostrará con fondo gris oscuro para distinguirlo de los anuncios sin gestionar.'
            : 'Al aceptar confirmas que se ocultará de tu listado personalizado y no se mostrará por defecto.'
        }
        helperText={
          pendingCategoryConfirm &&
          CATEGORY_TO_META[pendingCategoryConfirm.category].isAlwaysHidden
            ? '(Los anuncios alquilados siempre se ocultan del listado. Puedes revisarlos o restaurarlos en Mi cuenta → Alquilados.)'
            : pendingCategoryConfirm?.category === 'contacted' &&
              !appliedFilters.hideContacted
            ? '(Si quieres ocultarlo más adelante, abre filtros y marca «OCULTAR CONTACTADOS».)'
            : '(Si quieres volverlo a ver abre filtros y pulsa los checks correspondientes a tu elección: Mostrar o NO mostrar.)'
        }
        confirmLabel="SÍ"
        cancelLabel="NO"
        onConfirm={handleConfirmPendingCategory}
        onCancel={() => setPendingCategoryConfirm(null)}
      />

      {/* Non-blocking Toast */}
      {toast && (
        <div
          role="status"
          className="fixed right-4 bottom-4 left-4 z-50 mx-auto flex max-w-md items-center justify-between gap-4 rounded-xl bg-[#06143d] px-4 py-3 text-sm text-white shadow-xl sm:left-auto"
        >
          <span>{toast.message}</span>
          {toast.actionLabel && toast.actionView && (
            <button
              type="button"
              onClick={() => {
                setCurrentView(toast.actionView!);
                setToast(null);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="shrink-0 text-xs font-bold text-[#ff7b6b] hover:underline"
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
