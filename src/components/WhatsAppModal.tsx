import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, MapPin, X } from 'lucide-react';
import { PropertyListing } from '../types';
import { getOwnerDisplayName } from '../lib/listingFilters';
import { WhatsAppIcon } from './WhatsAppIcon';

interface WhatsAppModalProps {
  listing: PropertyListing | null;
  userDisplayName: string;
  onClose: () => void;
  onMarkContacted?: (listingId: string, sentMessage: string) => void;
}

interface TemplateContext {
  firstName: string;
  ownerFirstName: string;
  neighborhood: string;
  city: string;
  price: number;
}

interface IcebreakerTemplate {
  id: string;
  label: string;
  build: (ctx: TemplateContext) => string;
}

function greetHola(ownerFirstName: string): string {
  return ownerFirstName ? `Hola, ${ownerFirstName}.` : 'Hola.';
}

function greetHolaExcl(ownerFirstName: string): string {
  return ownerFirstName ? `¡Hola, ${ownerFirstName}!` : '¡Hola!';
}

function greetBuenas(ownerFirstName: string): string {
  return ownerFirstName ? `Buenas, ${ownerFirstName}.` : 'Buenas.';
}

const ICEBREAKER_TEMPLATES: ReadonlyArray<IcebreakerTemplate> = [
  {
    id: 'direct-visit',
    label: '1. Directo para visita',
    build: ({ firstName, ownerFirstName }) =>
      ownerFirstName
        ? `Hola, ${ownerFirstName}. Soy ${firstName}, ¿se puede visitar?`
        : `Hola, soy ${firstName}, ¿se puede visitar?`,
  },
  {
    id: 'friendly-available',
    label: '2. Amable y breve',
    build: ({ firstName, ownerFirstName, neighborhood, price }) =>
      `${greetHola(ownerFirstName)} Soy ${firstName}. He visto tu habitación en ${neighborhood} (${price} €/mes) y me interesa mucho. ¿Sigue disponible?`,
  },
  {
    id: 'responsible-intro',
    label: '3. Presentación responsable',
    build: ({ firstName, ownerFirstName, neighborhood }) =>
      `${greetHolaExcl(ownerFirstName)} Soy ${firstName}, una persona tranquila, limpia y responsable. Me encantaría saber si la habitación en ${neighborhood} sigue libre para ir a verla.`,
  },
  {
    id: 'zone-match',
    label: '4. Interés por la zona',
    build: ({ firstName, ownerFirstName, neighborhood }) =>
      `${greetHola(ownerFirstName)} Soy ${firstName}. Estoy buscando habitación por ${neighborhood} y la tuya encaja genial con lo que busco. ¿Cuándo te vendría bien una visita?`,
  },
  {
    id: 'long-stay',
    label: '5. Estancia larga',
    build: ({ firstName, ownerFirstName, neighborhood, city }) =>
      `${greetHolaExcl(ownerFirstName)} Soy ${firstName}. Busco habitación para larga estancia en ${neighborhood} (${city}) y me ha gustado mucho tu anuncio. ¿Podríamos concretar visita?`,
  },
  {
    id: 'quick-movein',
    label: '6. Entrada próxima',
    build: ({ firstName, ownerFirstName, neighborhood }) =>
      `${greetBuenas(ownerFirstName)} Soy ${firstName}. Acabo de ver tu anuncio en ${neighborhood}. ¿Está disponible para entrar pronto y se puede visitar esta semana?`,
  },
  {
    id: 'expenses-check',
    label: '7. Pregunta por gastos',
    build: ({ firstName, ownerFirstName, price }) =>
      `${greetHola(ownerFirstName)} Soy ${firstName}. ¿El precio de ${price} €/mes incluye gastos? Si te viene bien, me gustaría pasar a verla.`,
  },
  {
    id: 'custom-free',
    label: '8. Mensaje libre (escribe lo que quieras)',
    build: () => '',
  },
];

const GENERIC_OWNER_WORDS = new Set([
  'particular',
  'propietario',
  'propietaria',
  'anunciante',
  'usuario',
  'desconocido',
  'sin',
  'hola',
  'inmobiliaria',
  'agencia',
  'piso',
  'habitacion',
  'habitación',
  'alquiler',
]);

export function extractFirstName(fullName?: string | null): string {
  const cleaned = (fullName || '').trim();
  if (!cleaned) return '';
  return cleaned.split(/\s+/)[0] || '';
}

export function extractOwnerFirstName(rawName?: string | null): string {
  const cleaned = (rawName || '').trim();
  if (!cleaned) return '';
  const firstToken = cleaned
    .split(/[\s,;:/|()]+/)[0]
    ?.replace(/^[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+|[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+$/g, '');
  if (!firstToken || firstToken.length < 2) return '';
  if (GENERIC_OWNER_WORDS.has(firstToken.toLowerCase())) return '';
  return (
    firstToken.charAt(0).toUpperCase() + firstToken.slice(1).toLowerCase()
  );
}

export function buildWhatsAppDigits(rawPhone?: string | null): string {
  const digits = (rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.length === 9 && /^[6789]/.test(digits)) return `34${digits}`;
  return digits;
}

export function WhatsAppModal({
  listing,
  userDisplayName,
  onClose,
  onMarkContacted,
}: WhatsAppModalProps) {
  const defaultFirstName = extractFirstName(userDisplayName);
  const [firstName, setFirstName] = useState(defaultFirstName);
  const [selectedTemplateId, setSelectedTemplateId] = useState(
    ICEBREAKER_TEMPLATES[0].id
  );
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const closeTimerRef = useRef<number | null>(null);

  const ownerName = useMemo(
    () => (listing ? getOwnerDisplayName(listing.advertiserName) : ''),
    [listing]
  );
  const ownerFirstName = useMemo(
    () => (listing ? extractOwnerFirstName(listing.advertiserName) : ''),
    [listing]
  );

  const buildMessageFor = (templateId: string, nameValue: string) => {
    if (!listing) return '';
    const template =
      ICEBREAKER_TEMPLATES.find((t) => t.id === templateId) ||
      ICEBREAKER_TEMPLATES[0];
    const safeName = nameValue.trim() || 'tu nombre';
    return template.build({
      firstName: safeName,
      ownerFirstName,
      neighborhood: listing.neighborhood || listing.city,
      city: listing.city,
      price: listing.price,
    });
  };

  useEffect(() => {
    if (!listing) return;
    const initialName = extractFirstName(userDisplayName);
    setFirstName(initialName);
    setSelectedTemplateId(ICEBREAKER_TEMPLATES[0].id);
    setMessage(buildMessageFor(ICEBREAKER_TEMPLATES[0].id, initialName));
    setCopied(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing, userDisplayName]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  if (!listing) return null;

  const trimmedMessage = message.trim();
  const waDigits = buildWhatsAppDigits(listing.phoneFull);
  const canSend = Boolean(waDigits && trimmedMessage);
  const encodedMessage = encodeURIComponent(trimmedMessage);
  const isMobile =
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const whatsappUrl = canSend
    ? `https://api.whatsapp.com/send?phone=${waDigits}&text=${encodedMessage}`
    : '';
  const whatsappAppUrl = canSend
    ? `whatsapp://send?phone=${waDigits}&text=${encodedMessage}`
    : '';
  const isCustomMode = selectedTemplateId === 'custom-free';

  const handleSentAndClose = () => {
    onMarkContacted?.(listing.id, trimmedMessage);
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    // Defer unmounting the anchor briefly so mobile and desktop browsers finish opening WhatsApp.
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onClose();
    }, 150);
  };

  const handleTemplateChange = (nextTemplateId: string) => {
    setSelectedTemplateId(nextTemplateId);
    if (nextTemplateId === 'custom-free') {
      setMessage('');
      return;
    }
    setMessage(buildMessageFor(nextTemplateId, firstName));
  };

  const handleFirstNameChange = (nextName: string) => {
    setFirstName(nextName);
    if (selectedTemplateId !== 'custom-free') {
      setMessage(buildMessageFor(selectedTemplateId, nextName));
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.trim());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#06143d]/45 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="whatsapp-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-[#dce3ec] bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#25D366] text-white">
              <WhatsAppIcon className="h-5 w-5" />
            </span>
            <div>
              <h3
                id="whatsapp-modal-title"
                className="font-display text-lg font-extrabold text-[#0f2342]"
              >
                Chatear por WhatsApp
              </h3>
              <p className="mt-0.5 text-xs text-[#5c6f84]">
                Propietario:{' '}
                <strong className="text-[#0f2342]">{ownerName}</strong>
              </p>
              <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-[#5c6f84]">
                <MapPin className="h-3.5 w-3.5 text-[#25D366]" />
                {listing.neighborhood} — {listing.price} €/mes
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-[#0f2342]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* User first name */}
        <div className="mt-5">
          <label
            htmlFor="wa-first-name"
            className="mb-1.5 block text-xs font-semibold text-[#0f2342]"
          >
            Tu nombre de pila
          </label>
          <input
            id="wa-first-name"
            type="text"
            value={firstName}
            onChange={(e) => handleFirstNameChange(e.target.value)}
            placeholder="Ejemplo: Ana"
            className="h-10 w-full rounded-lg border border-[#cfd6df] bg-white px-3 text-sm text-[#0f2342] placeholder:text-slate-400 focus:border-[#25D366] focus:outline-none focus:ring-2 focus:ring-[#25D366]/20"
          />
        </div>

        {/* Icebreaker dropdown */}
        <div className="mt-4">
          <label
            htmlFor="wa-template-select"
            className="mb-1.5 block text-xs font-semibold text-[#0f2342]"
          >
            Elige un mensaje de presentación
          </label>
          <select
            id="wa-template-select"
            value={selectedTemplateId}
            onChange={(e) => handleTemplateChange(e.target.value)}
            className="h-10 w-full rounded-lg border border-[#cfd6df] bg-white px-3 text-sm text-[#0f2342] focus:border-[#25D366] focus:outline-none focus:ring-2 focus:ring-[#25D366]/20"
          >
            {ICEBREAKER_TEMPLATES.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {tpl.label}
              </option>
            ))}
          </select>
        </div>

        {/* Editable message */}
        <div className="mt-4">
          <label
            htmlFor="wa-message-text"
            className="mb-1.5 block text-xs font-semibold text-[#0f2342]"
          >
            {isCustomMode
              ? 'Escribe tu mensaje libre'
              : 'Mensaje listo para enviar (puedes editarlo)'}
          </label>
          <textarea
            id="wa-message-text"
            rows={4}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={
              isCustomMode
                ? 'Escribe aquí lo que quieras decirle al propietario...'
                : undefined
            }
            className="w-full rounded-lg border border-[#cfd6df] bg-white px-3 py-2 text-sm leading-relaxed text-[#0f2342] placeholder:text-slate-400 focus:border-[#25D366] focus:outline-none focus:ring-2 focus:ring-[#25D366]/20"
          />
        </div>

        {!waDigits && (
          <p className="mt-2 text-xs text-amber-700">
            Este anuncio no tiene un número de teléfono válido para WhatsApp.
            Puedes copiar el mensaje de arriba.
          </p>
        )}

        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
          <button
            type="button"
            disabled={!trimmedMessage}
            onClick={handleCopy}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg border border-[#cfd6df] bg-white px-4 text-sm font-semibold text-[#0f2342] hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copied ? (
              <>
                <Check className="h-4 w-4 text-emerald-600" />
                <span>Copiado</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4" />
                <span>Copiar mensaje</span>
              </>
            )}
          </button>

          {whatsappUrl ? (
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleSentAndClose}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#25D366] px-5 text-sm font-bold text-white transition-colors hover:bg-[#1fb858]"
            >
              <WhatsAppIcon className="h-4 w-4 shrink-0" />
              <span>Enviar por WhatsApp</span>
            </a>
          ) : (
            <button
              type="button"
              disabled
              className="inline-flex h-10 cursor-not-allowed items-center justify-center gap-2 rounded-lg bg-[#25D366]/50 px-5 text-sm font-bold text-white"
            >
              <WhatsAppIcon className="h-4 w-4 shrink-0" />
              <span>Enviar por WhatsApp</span>
            </button>
          )}
        </div>

        {isMobile && whatsappAppUrl && (
          <div className="mt-3 text-center">
            <a
              href={whatsappAppUrl}
              onClick={handleSentAndClose}
              className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-[#0b7a4b] underline underline-offset-2 hover:text-[#085f3a]"
            >
              <WhatsAppIcon className="h-3.5 w-3.5 shrink-0" />
              <span>Abrir directamente en la app de WhatsApp</span>
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
