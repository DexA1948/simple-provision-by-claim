const axios = require('axios');

const SERVER_URL = 'http://localhost:3000';

async function testProvisioning() {
    console.log('\n=== Testing MQTT-based Provisioning ===\n');
    
    try {
        console.log('1. Checking server health...');
        const healthResponse = await axios.get(`${SERVER_URL}/api/health`);
        console.log('✓ Server is healthy');
        console.log('  Config:', healthResponse.data.config);
        
        console.log('\n2. Getting server configuration...');
        const configResponse = await axios.get(`${SERVER_URL}/api/config`);
        console.log('✓ Configuration retrieved');
        console.log('  IoT Endpoint:', configResponse.data.iotEndpoint);
        console.log('  Template:', configResponse.data.templateName);
        console.log('  Template ARN:', configResponse.data.templateArn);
        
        console.log('\n3. Provisioning a new device...');
        const deviceData = {
            serialNumber: `TEST-SN-${Date.now()}`,
            verCode: 'V1.0.0',
            deviceVersion: 'POS-2024',
            category: 'Payment-Terminal',
            organization: 'Nabil Bank Test'
        };
        
        console.log('  Device Data:', deviceData);
        
        const provisionResponse = await axios.post(`${SERVER_URL}/api/provision`, deviceData);
        
        if (provisionResponse.data.success) {
            console.log('\n✓ Device provisioned successfully!');
            console.log('\nProvisioning Result:');
            console.log('  Thing Name:', provisionResponse.data.thingName);
            console.log('  Certificate ID:', provisionResponse.data.certificates.certificateId);
            console.log('  IoT Endpoint:', provisionResponse.data.metadata.iotEndpoint);
            
            if (provisionResponse.data.deviceConfiguration) {
                console.log('\nDevice Configuration:');
                Object.entries(provisionResponse.data.deviceConfiguration).forEach(([key, value]) => {
                    console.log(`  ${key}: ${value}`);
                });
            }
            
            console.log('\n✓ Certificates received:');
            console.log('  - Certificate PEM: ' + (provisionResponse.data.certificates.certificatePem ? '✓' : '✗'));
            console.log('  - Private Key: ' + (provisionResponse.data.certificates.privateKey ? '✓' : '✗'));
            console.log('  - Root CA: ' + (provisionResponse.data.certificates.rootCA ? '✓' : '✗'));
            
            console.log('\n=== Test Completed Successfully ===');
            return provisionResponse.data;
        } else {
            console.error('✗ Provisioning failed:', provisionResponse.data.error);
        }
    } catch (error) {
        console.error('\n✗ Test failed:');
        if (error.response) {
            console.error('  Status:', error.response.status);
            console.error('  Error:', error.response.data.error || error.response.data);
        } else if (error.request) {
            console.error('  No response from server. Is the server running?');
            console.error('  Start the server with: node mqtt-provisioning-simplified.js');
        } else {
            console.error('  Error:', error.message);
        }
    }
}

if (require.main === module) {
    testProvisioning();
}

module.exports = { testProvisioning };