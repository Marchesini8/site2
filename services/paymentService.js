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

  if (process.env.IRONPAY_PRODUCT_HASH && process.env.IRONPAY_PRODUCT_HASH !== matchingProduct.hash) {
    console.warn('IRONPAY_PRODUCT_HASH nao corresponde a oferta ativa; usando o produto vinculado a oferta.');
  }

  cachedOfferProduct = {
    offerHash,
    productHash: matchingProduct.hash,
    expiresAt: Date.now() + 5 * 60 * 1000,
  };
  return matchingProduct.hash;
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

  if (!name || !phoneNumber || !document) {
    const error = new Error('Nome, telefone e CPF/CNPJ sao obrigatorios para gerar o PIX');
    error.statusCode = 400;
    throw error;
  }

  if (email && !/^\S+@\S+\.\S+$/.test(email)) {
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
          ...(validatedCustomer.email ? { email: validatedCustomer.email } : {}),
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

    const pixCode =
      response.data.pix_code ||
      response.data.pixCode ||
      response.data.pix?.pix_qr_code ||
      response.data.pix_qr_code ||
      null;

    if (!pixCode) {
      const invalidResponseError = new Error(
        `IronPay respondeu sem codigo PIX valido: ${JSON.stringify(response.data)}`
      );
      invalidResponseError.statusCode = 502;
      throw invalidResponseError;
    }

    const transactionHash =
      response.data.transaction_hash ||
      response.data.hash ||
      response.data.transaction?.hash ||
      response.data.transaction?.transaction_hash ||
      null;

    return {
      pix_code: pixCode,
      pix_base64:
        response.data.qr_code ||
        response.data.pix_base64 ||
        response.data.qrCode ||
        response.data.pix?.qr_code_base64 ||
        null,
      pix_url: response.data.pix?.pix_url || null,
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
