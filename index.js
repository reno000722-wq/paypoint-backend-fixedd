const midtransClient = require('midtrans-client');
const crypto = require('crypto');

// Midtrans Configuration
const snap = new midtransClient.Snap({
    isProduction: true,
    serverKey: 'Mid-server-MvCBIby0haOKAQcN8SQWMuzp',
    clientKey: 'Mid-client-39wLDpap6KFs9ntj'
});

// Digiflazz Configuration
const DIGIFLAZZ = {
    username: 'vojoceD7Y1Zg',
    apiKey: 'e4f8f93e-8629-5374-85a7-fa5f3907c8ea',
    url: 'https://api.digiflazz.com/v1'
};

// In-memory storage (temporary - until database added)
const transactions = new Map();
const pendingPayments = new Map();

// Helper: Generate Digiflazz signature
function generateDigiflazzSignature(refId) {
    const data = DIGIFLAZZ.username + DIGIFLAZZ.apiKey + refId;
    return crypto.createHash('md5').update(data).digest('hex');
}

// Helper: Call Digiflazz API
async function callDigiflazz(endpoint, data) {
    const refId = 'REF' + Date.now();
    const signature = generateDigiflazzSignature(refId);
    
    const payload = {
        username: DIGIFLAZZ.username,
        sign: signature,
        ...data
    };

    const response = await fetch(`${DIGIFLAZZ.url}/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });

    return await response.json();
}

// Get price list from Digiflazz
async function getPriceList(type = 'pulsa') {
    try {
        const result = await callDigiflazz('price-list', { cmd: 'prepaid' });
        
        console.log('Digiflazz raw response:', JSON.stringify(result).substring(0, 500));
        
        if (result.data && Array.isArray(result.data)) {
            let filtered = result.data;
            
            // Only filter by category, no status filter
            if (type === 'pulsa') {
                filtered = filtered.filter(item => 
                    item.category === 'Pulsa' && 
                    item.brand
                );
            } else if (type === 'data') {
                filtered = filtered.filter(item => item.category === 'Data');
            } else if (type === 'pln') {
                filtered = filtered.filter(item => item.category === 'PLN');
            }
            
            console.log(`Filtered ${type} products:`, filtered.length);
            
            return filtered.slice(0, 100); // Return top 100 products
        }
        
        console.log('No data in Digiflazz response');
        return [];
    } catch (error) {
        console.error('Get price list error:', error);
        return [];
    }
}

// Purchase product from Digiflazz
async function purchaseProduct(sku, customerId, refId) {
    try {
        const result = await callDigiflazz('transaction', {
            ref_id: refId,
            customer_no: customerId,
            buyer_sku_code: sku
        });
        
        return result;
    } catch (error) {
        console.error('Purchase error:', error);
        throw error;
    }
}

// Check Digiflazz balance
async function checkBalance() {
    try {
        const result = await callDigiflazz('cek-saldo', {});
        return result;
    } catch (error) {
        console.error('Check balance error:', error);
        return { data: { deposit: 0 } };
    }
}

module.exports = async (req, res) => {
    // Enable CORS
    res.setHeader('Access-Control-Allow-Credentials', true);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS,PATCH,DELETE,POST,PUT');
    res.setHeader('Access-Control-Allow-Headers', 'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version');

    if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
    }

    const { pathname } = new URL(req.url, `http://${req.headers.host}`);

    // Health check
    if (pathname === '/' || pathname === '/api' || pathname === '/api/') {
        const balance = await checkBalance();
        return res.status(200).json({ 
            status: 'OK', 
            message: 'PayPoint API with Digiflazz is running',
            timestamp: new Date().toISOString(),
            integrations: {
                midtrans: true,
                digiflazz: true,
                digiflazz_balance: balance.data?.deposit || 0
            }
        });
    }

    // Get products
    if (pathname === '/api/products' && req.method === 'GET') {
        try {
            const url = new URL(req.url, `http://${req.headers.host}`);
            const type = url.searchParams.get('type') || 'pulsa';
            
            const products = await getPriceList(type);
            
            return res.status(200).json({
                success: true,
                type: type,
                count: products.length,
                products: products.map(p => ({
                    sku: p.buyer_sku_code,
                    name: p.product_name,
                    brand: p.brand,
                    category: p.category,
                    price: p.price,
                    admin: 1500,
                    total: p.price + 1500,
                    status: p.seller_product_status ? 'available' : 'unavailable'
                }))
            });
        } catch (error) {
            return res.status(500).json({
                success: false,
                message: 'Failed to get products',
                error: error.message
            });
        }
    }

    // Create transaction with real product
    if (pathname === '/api/create-transaction' && req.method === 'POST') {
        try {
            const {
                sku,
                customer_no,
                product_name,
                price,
                customer_email,
                customer_name
            } = req.body;

            if (!sku || !customer_no || !price || !customer_email || !customer_name) {
                return res.status(400).json({
                    success: false,
                    message: 'Missing required fields'
                });
            }

            const adminFee = 1500;
            const totalAmount = parseInt(price) + adminFee;
            const orderId = `PPOB-${Date.now()}`;

            // Save pending payment
            pendingPayments.set(orderId, {
                orderId,
                sku,
                customer_no,
                product_name,
                price: parseInt(price),
                admin_fee: adminFee,
                total: totalAmount,
                customer_email,
                customer_name,
                status: 'pending',
                created_at: new Date().toISOString()
            });

            // Create Midtrans transaction
            const parameter = {
                transaction_details: {
                    order_id: orderId,
                    gross_amount: totalAmount
                },
                customer_details: {
                    first_name: customer_name,
                    email: customer_email,
                    phone: customer_no
                },
                item_details: [
                    {
                        id: sku,
                        price: parseInt(price),
                        quantity: 1,
                        name: product_name
                    },
                    {
                        id: 'admin-fee',
                        price: adminFee,
                        quantity: 1,
                        name: 'Biaya Admin'
                    }
                ]
            };

            const transaction = await snap.createTransaction(parameter);

            return res.status(200).json({
                success: true,
                order_id: orderId,
                snap_token: transaction.token,
                redirect_url: transaction.redirect_url
            });

        } catch (error) {
            console.error('Transaction error:', error);
            return res.status(500).json({
                success: false,
                message: 'Failed to create transaction',
                error: error.message
            });
        }
    }

    // Midtrans notification webhook
    if (pathname === '/api/midtrans-notification' && req.method === 'POST') {
        try {
            const coreApi = new midtransClient.CoreApi({
                isProduction: true,
                serverKey: 'Mid-server-MvCBIby0haOKAQcN8SQWMuzp',
                clientKey: 'Mid-client-39wLDpap6KFs9ntj'
            });

            const notification = req.body;
            const statusResponse = await coreApi.transaction.notification(notification);

            const orderId = statusResponse.order_id;
            const transactionStatus = statusResponse.transaction_status;
            const fraudStatus = statusResponse.fraud_status;

            console.log(`Notification: ${orderId} - ${transactionStatus} - ${fraudStatus}`);

            // If payment success, purchase from Digiflazz
            if ((transactionStatus === 'capture' && fraudStatus === 'accept') || 
                transactionStatus === 'settlement') {
                
                const pendingPayment = pendingPayments.get(orderId);
                
                if (pendingPayment && pendingPayment.status === 'pending') {
                    console.log(`Processing purchase for ${orderId}...`);
                    
                    try {
                        // Purchase from Digiflazz
                        const purchaseResult = await purchaseProduct(
                            pendingPayment.sku,
                            pendingPayment.customer_no,
                            orderId
                        );
                        
                        console.log('Digiflazz result:', purchaseResult);
                        
                        // Save completed transaction
                        const completedTrx = {
                            ...pendingPayment,
                            status: 'success',
                            digiflazz_response: purchaseResult,
                            completed_at: new Date().toISOString()
                        };
                        
                        transactions.set(orderId, completedTrx);
                        pendingPayments.delete(orderId);
                        
                        console.log(`✅ Transaction ${orderId} completed successfully!`);
                        
                    } catch (error) {
                        console.error(`❌ Digiflazz purchase failed for ${orderId}:`, error);
                        
                        // Save failed transaction
                        transactions.set(orderId, {
                            ...pendingPayment,
                            status: 'failed',
                            error: error.message,
                            failed_at: new Date().toISOString()
                        });
                    }
                }
            }

            return res.status(200).json({
                success: true,
                message: 'Notification processed'
            });

        } catch (error) {
            console.error('Notification error:', error);
            return res.status(500).json({
                success: false,
                message: 'Failed to process notification',
                error: error.message
            });
        }
    }

    // Get transaction history
    if (pathname === '/api/transactions' && req.method === 'GET') {
        const allTransactions = Array.from(transactions.values());
        return res.status(200).json({
            success: true,
            count: allTransactions.length,
            transactions: allTransactions
        });
    }

    // Get single transaction
    if (pathname.startsWith('/api/transaction/') && req.method === 'GET') {
        const orderId = pathname.split('/').pop();
        const transaction = transactions.get(orderId) || pendingPayments.get(orderId);
        
        if (transaction) {
            return res.status(200).json({
                success: true,
                transaction
            });
        }
        
        return res.status(404).json({
            success: false,
            message: 'Transaction not found'
        });
    }

    // 404
    return res.status(404).json({
        success: false,
        message: 'Endpoint not found'
    });
};
