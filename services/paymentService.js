const axios = require('axios');

const DEFAULT_DONATION_AMOUNT = Number(process.env.DONATION_AMOUNT || 20);
const DONATION_ITEM_TITLE = 'Doacao para o tratamento do Lucas';
let cachedOfferProduct = null;

function assertPaymentConfig() {
  if (!process.env.PAYMENT_API_URL || !process.env.PAYMENT_API_KEY) {
    const error = new Error('PAYMENT_API_URL ou PAYMENT_API_KEY nao configurado no .env');
    error.statusCode = 500;
    throw error;
  }

  if (!process.env.IRONPAY_OFFER_HASH) {
    const error = new Error('IRONPAY_OFFER_HASH nao configurado no .env');
    error.statusCode = 500;
    throw error;
  }
}

async function resolveProductHashForOffer(offerHash) {
  if (
    cachedOfferProduct
    && cachedOfferProduct.offerHash === offerHash
    && cachedOfferProduct.expiresAt > Date.now()
  ) {
    return cachedOfferProduct.productHash;
  }

  const response = await axios.get(`${process.env.PAYMENT_API_URL.replace(/\/+$/, '')}/products`, {
    params: { api_token: process.env.PAYMENT_API_KEY },
    headers: { Accept: 'application/json' },
    timeout: 15000,
    proxy: false,
  });
  const products = Array.isArray(response.data)
    ? response.data
    : Array.isArray(response.data?.data)
      ? response.data.data
      : Array.isArray(response.data?.products)
        ? response.data.products
        : [];
  const matchingProduct = products.find((product) =>
    Number(product.status) === 1
    && product.hash
    && Array.isArray(product.offers)
    && product.offers.some((offer) => offer.hash === offerHash)
  );

  if (!matchingProduct) {
    const error = new Error('A oferta PIX configurada nao esta vinculada a um produto ativo na IronPay.');
    error.statusCode = 500;
    throw error;
  }

  cachedOfferProduct = {
    offerHash,
    productHash: matchingProduct.hash,
    expiresAt: Date.now() + 5 * 60 * 1000,
  };
  return matchingProduct.hash;
}

function collectResponseObjects(root) {
  const objects = [];
  const queue = [{ value: root, depth: 0 }];
  const visited = new Set();
  const envelopeKeys = ['data', 'result', 'transaction', 'payment', 'pix', 'charge', 'payload', 'pix_data'];

  while (queue.length && objects.length < 40) {
    const { value, depth } = queue.shift();
    if (!value || typeof value !== 'object' || visited.has(value)) continue;
    visited.add(value);
    if (Array.isArray(value)) {
      for (const item of value) queue.push({ value: item, depth: depth + 1 });
      continue;
    }

    objects.push(value);
    if (depth < 4) {
      for (const key of envelopeKeys) {
        if (value[key] && typeof value[key] === 'object') {
          queue.push({ value: value[key], depth: depth + 1 });
        }
      }
    }
  }

  return objects;
}

function firstResponseString(objects, keys) {
  for (const object of objects) {
    for (const key of keys) {
      const value = object[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return null;
}

function normalizeTracking(tracking = {}) {
  return {
    src: tracking.src || '',
    utm_source: tracking.utm_source || '',
    utm_medium: tracking.utm_medium || '',
    utm_campaign: tracking.utm_campaign || '',
    utm_term: tracking.utm_term || '',
    utm_content: tracking.utm_content || '',
  };
}

function onlyDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

function validateCustomer(customer = {}) {
  const name = String(customer.name || '').trim();
  const email = String(customer.email || '').trim();
  const phoneNumber = onlyDigits(customer.phone_number || customer.phone);
  const document = onlyDigits(customer.document || customer.cpf);

  if (!name || !email || !phoneNumber || !document) {
    const error = new Error('Nome, e-mail, telefone e CPF/CNPJ sao obrigatorios para gerar o PIX');
    error.statusCode = 400;
    throw error;
  }

  if (!/^\S+@\S+\.\S+$/.test(email)) {
    const error = new Error('Informe um e-mail valido');
    error.statusCode = 400;
    throw error;
  }

  if (phoneNumber.length < 10 || phoneNumber.length > 13) {
    const error = new Error('Informe um telefone valido, somente com numeros');
    error.statusCode = 400;
    throw error;
  }

  if (![11, 14].includes(document.length) || /^(\d)\1+$/.test(document)) {
    const error = new Error('Informe um CPF ou CNPJ valido, somente com numeros');
    error.statusCode = 400;
    throw error;
  }

  return { name, email, phoneNumber, document };
}

async function createIronPayPixPayment({
  amount,
  title,
  customer,
  delivery = {},
  tracking = {},
}) {
  const validatedCustomer = validateCustomer(customer);
  const normalizedAmount = Number.isFinite(amount) && amount > 0
    ? amount
    : DEFAULT_DONATION_AMOUNT;
  const totalInCents = Math.round(normalizedAmount * 100);
  const pixEndpoint = process.env.PAYMENT_PIX_ENDPOINT || '/payments';
  const offerHash = process.env.IRONPAY_OFFER_HASH;
  const postbackUrl = process.env.IRONPAY_POSTBACK_URL;
  const expireInDays = Number(process.env.IRONPAY_EXPIRE_IN_DAYS || 1);
  assertPaymentConfig();
  const productHash = await resolveProductHashForOffer(offerHash);
  const cart = [{
    product_hash: productHash,
    title,
    cover: null,
    price: totalInCents,
    quantity: 1,
    operation_type: 1,
    tangible: false,
  }];

  try {
    const response = await axios.post(
      `${process.env.PAYMENT_API_URL}${pixEndpoint}`,
      {
        offer_hash: offerHash,
        amount: totalInCents,
        payment_method: 'pix',
        installments: 1,
        expire_in_days: expireInDays,
        transaction_origin: 'api',
        postback_url: postbackUrl,
        cart,
        customer: {
          name: validatedCustomer.name,
          email: validatedCustomer.email,
          phone_number: validatedCustomer.phoneNumber,
          document: validatedCustomer.document,
          street_name: customer.street_name || delivery.address || '',
          number: customer.number || delivery.number || '',
          complement: customer.complement || delivery.complement || '',
          neighborhood: customer.neighborhood || delivery.neighborhood || process.env.DEFAULT_NEIGHBORHOOD || '',
          city: customer.city || delivery.city || '',
          state: customer.state || delivery.state || process.env.DEFAULT_STATE || '',
          zip_code: customer.zip_code || delivery.zip_code || delivery.cep || '',
        },
        tracking: normalizeTracking(tracking),
      },
      {
        params: {
          api_token: process.env.PAYMENT_API_KEY,
        },
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        proxy: false,
      }
    );

    const responseObjects = collectResponseObjects(response.data);
    const explicitPixCode = firstResponseString(responseObjects, [
      'pix_code',
      'pixCode',
      'pix_qr_code',
      'pixQrCode',
      'copy_paste',
      'copyPaste',
      'copy_paste_code',
      'copyPasteCode',
      'brcode',
      'br_code',
      'emv_payload',
      'emvPayload',
    ]);
    const qrValue = firstResponseString(responseObjects, ['qr_code', 'qrCode']);
    const pixCode = explicitPixCode || (qrValue && /^000201/.test(qrValue) ? qrValue : null);

    if (!pixCode) {
      const invalidResponseError = new Error(
        `IronPay respondeu sem codigo PIX valido: ${JSON.stringify(response.data)}`
      );
      invalidResponseError.statusCode = 502;
      throw invalidResponseError;
    }

    const transactionHash = firstResponseString(responseObjects, [
      'transaction_hash',
      'transactionHash',
      'hash',
    ]);

    const pixBase64 = firstResponseString(responseObjects, [
      'qr_code_base64',
      'pix_base64',
      'qrCodeBase64',
    ]) || (qrValue && !/^000201/.test(qrValue) && !/^https?:\/\//i.test(qrValue) ? qrValue : null);
    const pixUrl = firstResponseString(responseObjects, ['pix_url', 'pixUrl'])
      || (qrValue && /^https?:\/\//i.test(qrValue) ? qrValue : null);

    return {
      pix_code: pixCode,
      pix_base64: pixBase64,
      pix_url: pixUrl,
      charged_total: normalizedAmount,
      product_total: 0,
      shipping_total: normalizedAmount,
      source: 'ironpay',
      transaction_hash: transactionHash,
      raw: response.data,
    };
  } catch (error) {
    const providerError = error.response?.data || error.message;
    console.error('Erro ao criar pagamento na IronPay:', providerError);

    const paymentError = new Error(
      `Falha ao gerar PIX na IronPay: ${typeof providerError === 'string' ? providerError : JSON.stringify(providerError)}`
    );
    paymentError.statusCode = error.response?.status || 502;
    throw paymentError;
  }
}

exports.createPixPayment = async ({ items, customer, delivery, tracking }) => {
  const requestedAmount = Number(items?.[0]?.price || items?.[0]?.amount || DEFAULT_DONATION_AMOUNT);

  return createIronPayPixPayment({
    amount: requestedAmount,
    title: DONATION_ITEM_TITLE,
    customer,
    delivery,
    tracking,
  });
};

exports.DEFAULT_DONATION_AMOUNT = DEFAULT_DONATION_AMOUNT;
