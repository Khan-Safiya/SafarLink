const { test } = require('node:test');
const assert = require('node:assert/strict');
const { plannerReply } = require('../formatter');

const fare = (mode) => ({ mode, route_number: 1, distance_km: 3, duration_minutes: 20, estimated_fare_inr: 20 });
const routeData = { buddy: { type: 'route' }, fares: { cheapest: fare('Bus'), fastest: fare('Auto / Cab'), best_value: fare('Bus') } };

test('a clarify question is sent as text instead of fare options', () => {
    const data = { ...routeData, buddy: { type: 'clarify', answer: "Which 'Station' do you mean: A or B?" } };
    assert.equal(plannerReply(data), "Which 'Station' do you mean: A or B?");
});

test('a refusal or places answer is sent as text', () => {
    assert.equal(plannerReply({ ...routeData, buddy: { type: 'general', answer: 'I can help with travel in Pune.' } }),
        'I can help with travel in Pune.');
});

test('no routes at all gets a plain message, not a bookable N/A option', () => {
    const empty = fare('N/A');
    assert.match(plannerReply({ buddy: { type: 'route' }, fares: { cheapest: empty, fastest: empty, best_value: empty } }),
        /couldn't find/);
});

test('real routes return null so the fare options are shown', () => {
    assert.equal(plannerReply(routeData), null);
});
