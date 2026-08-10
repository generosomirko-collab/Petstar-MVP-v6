# Petstar MVP v6

Petstar è una web app/PWA per trasformare le foto degli animali con IA.
**Offerta: €4,99 per 5 trasformazioni.**

## Cosa è stato completato
- UI mobile-first Petstar
- upload JPG/PNG/WEBP fino a 10 MB
- 6 stili
- crediti persistenti su file JSON
- generazione immagini via OpenAI Images API
- credito riservato e restituito se la generazione fallisce
- Stripe Checkout a €4,99
- webhook Stripe con verifica della firma e protezione dagli eventi duplicati
- PWA installabile
- chiavi API solo lato server

## Avvio
Richiede Node.js 20+.

```bash
npm install
cp .env.example .env
npm start
```

Apri http://localhost:3000.

Per i test senza pagamento reale puoi usare `DEMO_PURCHASES=true`. Prima della produzione deve essere `false`.

## Produzione
1. Imposta `OPENAI_API_KEY`.
2. Imposta `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET`.
3. Imposta `PUBLIC_BASE_URL` con il dominio HTTPS reale.
4. Configura Stripe per inviare `checkout.session.completed` a `/api/stripe/webhook`.
5. Aggiungi autenticazione reale (l'MVP usa un identificatore locale), storage privato/CDN, rate limiting, moderazione e policy privacy/termini.
6. Per pubblicazione su App Store/Google Play, avvolgi la PWA con Capacitor o usa un client nativo.

## Importante
Il pacchetto non contiene chiavi segrete e non effettua addebiti finché Stripe non viene configurato.
